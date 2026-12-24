import { readFile } from 'node:fs/promises'
import type { GibberishChunk, GibberishOptions } from './types.js'

export interface VocabAssetFile {
  readonly sourceRepo: string
  readonly rawVocabSize: number
  readonly cleanedVocabSize: number
  readonly generatedAt?: string
  readonly tokens: readonly string[]
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Keeps the chaotic glyph appearance while making sampled tokens safe for
 * Markdown/HTML chat renderers: raw `<`/`>` become fullwidth `＜`/`＞` so random
 * draws can never form an unclosed HTML tag (e.g. `<script`) that swallows the
 * rest of the message, and embedded newlines/tabs collapse to one space so
 * random line breaks cannot form Markdown headings or code fences.
 */
export function sanitizeSampledToken(token: string): string {
  return token
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[\r\n\t\v\f]+/g, ' ')
}

/**
 * Gibberish "LLM" powered by uniform random sampling U(0, |V|-1) over a cleaned
 * real LLM tokenizer vocabulary (default: DeepSeek-R1 tokenizer.json).
 *
 * Mathematically equivalent to flattening all next-token logits to 0 (T -> +∞).
 */
export class UniformVocabGibberishLlm {
  public readonly sourceRepo: string
  public readonly tokens: readonly string[]

  constructor(tokens: readonly string[], sourceRepo = 'deepseek-ai/DeepSeek-R1') {
    if (tokens.length === 0) {
      throw new Error('Gibberish vocabulary cannot be empty')
    }
    this.tokens = tokens
    this.sourceRepo = sourceRepo
  }

  static async fromVocabFile(filePath: string): Promise<UniformVocabGibberishLlm> {
    const raw = await readFile(filePath, 'utf-8')
    const parsed = JSON.parse(raw) as VocabAssetFile
    if (!Array.isArray(parsed.tokens) || parsed.tokens.length === 0) {
      throw new Error(`Invalid vocabulary asset file: ${filePath}`)
    }
    return new UniformVocabGibberishLlm(parsed.tokens, parsed.sourceRepo)
  }

  sampleOne(rng: () => number = Math.random): string {
    const idx = Math.floor(rng() * this.tokens.length)
    return sanitizeSampledToken(this.tokens[idx]!)
  }

  sampleText(tokenCount: number, rng: () => number = Math.random): string {
    const parts: string[] = new Array(tokenCount)
    for (let i = 0; i < tokenCount; i++) {
      parts[i] = this.sampleOne(rng)
    }
    return parts.join('')
  }

  async *stream(
    options: GibberishOptions = {},
    rng: () => number = Math.random,
  ): AsyncGenerator<GibberishChunk, { reasoningTokens: number; textTokens: number }, void> {
    const {
      minTokens = 48,
      maxTokens = 140,
      minReasoningTokens = 20,
      maxReasoningTokens = 56,
      includeReasoning = false,
      tokenDelayMs = 18,
      signal,
    } = options

    const pickCount = (min: number, max: number) => {
      const lo = Math.max(1, Math.floor(min))
      const hi = Math.max(lo, Math.floor(max))
      return lo + Math.floor(rng() * (hi - lo + 1))
    }

    let reasoningTokens = 0
    if (includeReasoning) {
      const targetReasoning = pickCount(minReasoningTokens, maxReasoningTokens)
      for (let i = 0; i < targetReasoning; i++) {
        signal?.throwIfAborted()
        yield { kind: 'reasoning', text: this.sampleOne(rng) }
        reasoningTokens += 1
        if (tokenDelayMs > 0) {
          await sleep(tokenDelayMs, signal)
        }
      }
    }

    const targetText = pickCount(minTokens, maxTokens)
    let textTokens = 0
    for (let i = 0; i < targetText; i++) {
      signal?.throwIfAborted()
      yield { kind: 'text', text: this.sampleOne(rng) }
      textTokens += 1
      if (tokenDelayMs > 0) {
        await sleep(tokenDelayMs, signal)
      }
    }

    return { reasoningTokens, textTokens }
  }
}
