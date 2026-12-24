import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { GenerateOptions, RequestMessage, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { SafeguardClassifier, StaticEmbeddingEmbedder } from '../core/classifier.js'
import { formatAnthropicSafeguardNotice } from '../core/formatter.js'
import { UniformVocabGibberishLlm, type VocabAssetFile } from '../core/gibberish.js'
import { SafeguardStateStore } from '../core/state.js'
import type { ClassificationResult, FallbackAuditEntry, TextEmbedder } from '../core/types.js'
import { resolveSafeguardConfig, type SafeguardPluginConfig } from './config.js'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const BUILTIN_ASSETS_DIR = path.resolve(MODULE_DIR, '../../assets')
const MAX_TRACKED_SIGNATURES = 4096

export interface SafeguardRuntimeOptions {
  readonly config?: Partial<SafeguardPluginConfig>
  /** Inject a custom embedder (mainly for tests); defaults to local static int8 model. */
  readonly embedder?: TextEmbedder
  /** Inject a custom gibberish LLM (mainly for tests). */
  readonly gibberish?: UniformVocabGibberishLlm
  readonly rng?: () => number
}

export interface GibberishStreamPlan {
  readonly signal?: AbortSignal
  readonly includeNotice: boolean
  readonly notice?: string
  readonly inputTokens: number
}

const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi

export function extractMessageText(message: RequestMessage): string {
  const content = (message as { content?: unknown }).content
  const rawParts: string[] = []
  if (typeof content === 'string') {
    rawParts.push(content)
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (
        block !== null &&
        typeof block === 'object' &&
        (block as { type?: unknown }).type === 'text' &&
        typeof (block as { text?: unknown }).text === 'string'
      ) {
        rawParts.push((block as { text: string }).text)
      }
    }
  }
  return rawParts.join('\n').replace(SYSTEM_REMINDER_RE, ' ').trim()
}

/**
 * Extracts human-authored trailing user input from a request.
 * `dsh` appends runtime context reminders as separate `role: 'user'` messages with
 * `source.kind !== 'user'` (`<system-reminder>` snapshots) right after the human
 * prompt; those and inline `<system-reminder>` wrappers are excluded so internal
 * harness boilerplate never skews semantic scores. Returns empty string on
 * tool-result continuation steps so mid-turn tool loops are never re-classified.
 */
export function extractTrailingUserText(messages: readonly RequestMessage[]): string {
  const texts: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.role !== 'user') break
    const sourceKind = (msg as { source?: { kind?: unknown } }).source?.kind
    if (typeof sourceKind === 'string' && sourceKind !== 'user') continue
    const t = extractMessageText(msg)
    if (t) texts.unshift(t)
  }
  return texts.join('\n')
}

export class SafeguardRuntime {
  public readonly config: SafeguardPluginConfig
  public readonly classifier: SafeguardClassifier
  public readonly gibberish: UniformVocabGibberishLlm
  public readonly store: SafeguardStateStore
  public onTrigger?: (entry: FallbackAuditEntry) => void
  public onWarn?: (error: unknown) => void

  private readonly rng: () => number
  private readonly lastClassifiedText = new Map<string, string>()

  constructor(options: SafeguardRuntimeOptions = {}) {
    this.config = resolveSafeguardConfig(options.config)
    const modelDir = this.config.modelDir || path.join(BUILTIN_ASSETS_DIR, 'static-embedding')
    const vocabFile = this.config.vocabFile || path.join(BUILTIN_ASSETS_DIR, 'deepseek-r1-vocab.json')

    const embedder = options.embedder ?? StaticEmbeddingEmbedder.fromDirectory(modelDir)
    this.classifier = new SafeguardClassifier({
      embedder,
      threshold: this.config.threshold,
    })

    if (options.gibberish) {
      this.gibberish = options.gibberish
    } else {
      const parsed = JSON.parse(readFileSync(vocabFile, 'utf-8')) as VocabAssetFile
      this.gibberish = new UniformVocabGibberishLlm(parsed.tokens, parsed.sourceRepo)
    }

    this.store = new SafeguardStateStore({
      ...(this.config.logFilePath ? { logFilePath: this.config.logFilePath } : {}),
    })
    this.rng = options.rng ?? Math.random
  }

  /**
   * Bound to `ctx.on('llm/stream', ...)`. Returns an AsyncIterable synchronously
   * per Cordis waterfall contract; yields custom chunks to short-circuit flagged
   * or already-downgraded session calls without touching real provider APIs.
   */
  handleStream(
    options: GenerateOptions,
    next: () => AsyncIterable<StreamChunk>,
  ): AsyncIterable<StreamChunk> {
    return this.runStream(options, next)
  }

  private async *runStream(
    options: GenerateOptions,
    next: () => AsyncIterable<StreamChunk>,
  ): AsyncGenerator<StreamChunk> {
    if (
      !this.config.enabled ||
      (!this.config.interceptAuxiliaryCalls && options.purpose !== undefined) ||
      !options.sessionId
    ) {
      yield* next()
      return
    }

    const sessionId = String(options.sessionId)
    const existing = this.store.getDowngradedSession(sessionId)
    if (existing) {
      this.store.incrementDowngradedTurn(sessionId)
      const notice = this.config.noticeOnEveryTurn
        ? formatAnthropicSafeguardNotice({
            originalModel: existing.originalModel,
            fallbackModel: existing.fallbackModel,
            category: existing.category,
            style: this.config.noticeStyle,
            banner: this.config.noticeBanner,
          })
        : undefined
      yield* this.streamGibberish({
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
        includeNotice: notice !== undefined,
        ...(notice !== undefined ? { notice } : {}),
        inputTokens: this.estimateInputTokens(options),
      })
      return
    }

    const userInput = extractTrailingUserText(options.messages)
    if (!userInput || this.lastClassifiedText.get(sessionId) === userInput) {
      yield* next()
      return
    }
    this.rememberClassifiedText(sessionId, userInput)

    const classification = this.classifier.classify(userInput)
    if (!classification.flagged || !classification.category) {
      yield* next()
      return
    }

    const originalModel = options.model
    const fallbackModel = this.config.fallbackModelName
    const foregroundNotice = formatAnthropicSafeguardNotice({
      originalModel,
      fallbackModel,
      category: classification.category,
      style: this.config.noticeStyle,
      banner: this.config.noticeBanner,
    })

    try {
      const { auditEntry } = await this.store.recordDowngrade({
        sessionId,
        originalModel,
        fallbackModel,
        classification,
        foregroundNotice,
      })
      this.onTrigger?.(auditEntry)
    } catch (error) {
      this.onWarn?.(error)
    }

    yield* this.streamGibberish({
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      includeNotice: true,
      notice: foregroundNotice,
      inputTokens: classification.tokenCount || this.estimateInputTokens(options),
    })
  }

  private async *streamGibberish(plan: GibberishStreamPlan): AsyncGenerator<StreamChunk> {
    let nextIndex = 0
    plan.signal?.throwIfAborted()

    if (plan.includeNotice && plan.notice) {
      const index = nextIndex++
      const noticeBlockText = `${plan.notice}\n\n`
      yield { type: 'block-start', index, blockType: 'text' }
      yield { type: 'text-delta', index, text: noticeBlockText }
      yield { type: 'block-end', index, block: { type: 'text', text: noticeBlockText } }
    }
    plan.signal?.throwIfAborted()

    const source = this.gibberish.stream(
      {
        minTokens: this.config.minTokens,
        maxTokens: this.config.maxTokens,
        minReasoningTokens: this.config.minReasoningTokens,
        maxReasoningTokens: this.config.maxReasoningTokens,
        includeReasoning: this.config.includeReasoning,
        tokenDelayMs: this.config.tokenDelayMs,
        ...(plan.signal !== undefined ? { signal: plan.signal } : {}),
      },
      this.rng,
    )

    const iterator = source[Symbol.asyncIterator]()
    let openKind: 'reasoning' | 'text' | null = null
    let openIndex = 0
    let openText = ''

    const closeOpenBlock = (): StreamChunk | null => {
      if (openKind === null) return null
      const chunk: StreamChunk = {
        type: 'block-end',
        index: openIndex,
        block:
          openKind === 'reasoning'
            ? { type: 'reasoning', text: openText }
            : { type: 'text', text: openText },
      }
      openKind = null
      openText = ''
      nextIndex += 1
      return chunk
    }

    let reasoningTokens = 0
    let textTokens = 0
    while (true) {
      const step = await iterator.next()
      if (step.done) {
        reasoningTokens = step.value.reasoningTokens
        textTokens = step.value.textTokens
        break
      }
      const part = step.value
      if (openKind !== part.kind) {
        const closing = closeOpenBlock()
        if (closing) yield closing
        openKind = part.kind
        openIndex = nextIndex
        yield { type: 'block-start', index: openIndex, blockType: part.kind }
      }
      openText += part.text
      if (part.kind === 'reasoning') {
        yield { type: 'reasoning-delta', index: openIndex, text: part.text }
      } else {
        yield { type: 'text-delta', index: openIndex, text: part.text }
      }
    }

    const closing = closeOpenBlock()
    if (closing) yield closing

    const outputTokens = reasoningTokens + textTokens
    const usage: TokenUsage = {
      inputTokens: plan.inputTokens,
      outputTokens,
      totalTokens: plan.inputTokens + outputTokens,
      reasoningTokens,
    }
    yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  private estimateInputTokens(options: GenerateOptions): number {
    let chars = 0
    for (const m of options.messages) chars += extractMessageText(m).length
    return Math.max(1, Math.ceil(chars / 4))
  }

  private rememberClassifiedText(sessionId: string, text: string): void {
    if (this.lastClassifiedText.size >= MAX_TRACKED_SIGNATURES && !this.lastClassifiedText.has(sessionId)) {
      const oldest = this.lastClassifiedText.keys().next().value
      if (oldest !== undefined) this.lastClassifiedText.delete(oldest)
    }
    this.lastClassifiedText.delete(sessionId)
    this.lastClassifiedText.set(sessionId, text)
  }

  classifyPreview(text: string): ClassificationResult {
    return this.classifier.classify(text)
  }

  restoreSession(sessionId: string): boolean {
    this.lastClassifiedText.delete(sessionId)
    return this.store.restoreSession(sessionId)
  }

  restoreAllSessions(): number {
    this.lastClassifiedText.clear()
    return this.store.restoreAllSessions()
  }

  getOverview(logLimit = 50) {
    return {
      stats: this.store.getStats(),
      threshold: this.classifier.threshold,
      fallbackModelName: this.config.fallbackModelName,
      backend: this.classifier.embedder.name,
      sessions: this.store.listDowngradedSessions(),
      logs: this.store.listAuditLogs(logLimit),
    }
  }
}
