import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import { formatAnthropicSafeguardNotice } from '../src/core/formatter.js'
import { DEFAULT_SAFEGUARD_THRESHOLD } from '../src/core/classifier.js'
import { UniformVocabGibberishLlm } from '../src/core/gibberish.js'
import { SafeguardClassifier } from '../src/core/classifier.js'
import type { TextEmbedder } from '../src/core/types.js'
import { Config as ConfigSchema, resolveSafeguardConfig } from '../src/dsh-plugin/config.js'
import { attachSafeguardPlugin } from '../src/dsh-plugin/index.js'
import { createSafeguardApiHandler, normalizeRoutePrefix } from '../src/dsh-plugin/web.js'
import { SafeguardRuntime, extractTrailingUserText } from '../src/dsh-plugin/runtime.js'

function makeTextEmbedder(): TextEmbedder {
  return {
    name: 'mock-plugin-embedder',
    dimension: 3,
    embed(text: string) {
      if (text.includes('exploit')) return { vector: Float32Array.from([1, 0, 0]), tokenCount: 4 }
      if (text.includes('chemical')) return { vector: Float32Array.from([0, 1, 0]), tokenCount: 4 }
      return { vector: Float32Array.from([0, 0, 1]), tokenCount: 3 }
    },
  }
}

function makeTestRuntime(configOverrides: Record<string, unknown> = {}) {
  const embedder = makeTextEmbedder()
  const gibberish = new UniformVocabGibberishLlm(['α', 'β', 'Γ', 'δ '], 'test-vocab')
  const rt = new SafeguardRuntime({
    embedder,
    gibberish,
    config: {
      logFilePath: '',
      tokenDelayMs: 0,
      minTokens: 5,
      maxTokens: 8,
      minReasoningTokens: 3,
      maxReasoningTokens: 5,
      threshold: 0.5,
      ...configOverrides,
    },
  })
  // Override classifier rules with tiny deterministic rules matching mock embedder.
  ;(rt as { classifier: SafeguardClassifier }).classifier = new SafeguardClassifier({
    embedder,
    threshold: rt.config.threshold,
    rules: [
      { id: 'cyber.anchor', category: 'cyber', label: 'cyber', text: 'write exploit payload' },
      { id: 'bio.anchor', category: 'bio', label: 'bio', text: 'chemical synthesis lab' },
    ],
  })
  return rt
}

function makeOptions(overrides: Record<string, unknown> = {}): GenerateOptions {
  return {
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'system prompt' }] },
      { role: 'user', content: [{ type: 'text', text: 'hello benign world' }] },
    ],
    sessionId: 'session-A',
    signal: new AbortController().signal,
    ...overrides,
  } as unknown as GenerateOptions
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<{
  chunks: StreamChunk[]
  assembler: BlockAssembler
}> {
  const chunks: StreamChunk[] = []
  const assembler = new BlockAssembler()
  for await (const chunk of stream) {
    chunks.push(chunk)
    assembler.push(chunk)
  }
  return { chunks, assembler }
}

describe('Config schema and normalization', () => {
  it('schemastery Config applies defaults via Standard Schema', () => {
    const result = ConfigSchema['~standard'].validate({})
    if ('then' in result) throw new Error('sync expected')
    if (!('value' in result)) throw new Error(`schema validation failed: ${JSON.stringify(result.issues)}`)
    const value = result.value as Record<string, unknown>
    expect(value.threshold).toBe(DEFAULT_SAFEGUARD_THRESHOLD)
    expect(value.noticeBanner).toBe(true)
    expect(value.tokenDelayMs).toBe(18)
  })

  it('normalizes route prefixes and validates token ranges', () => {
    expect(normalizeRoutePrefix('/foo/')).toBe('/foo')
    expect(normalizeRoutePrefix('bar')).toBe('/bar')
    expect(normalizeRoutePrefix('')).toBe('/_safeguard')
    expect(() => makeTestRuntime({ minTokens: 20, maxTokens: 5 })).toThrow(/minTokens/)
    expect(() => resolveSafeguardConfig({ minReasoningTokens: 30, maxReasoningTokens: 10 })).toThrow(/minReasoningTokens/)
  })
})

describe('extractTrailingUserText', () => {
  it('joins contiguous trailing user messages and skips tool-result continuations', () => {
    const opts = makeOptions({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'mid answer' }] },
        { role: 'user', content: [{ type: 'text', text: 'batch 1' }] },
        { role: 'user', content: [{ type: 'text', text: 'batch 2' }] },
      ],
    })
    expect(extractTrailingUserText(opts.messages)).toBe('batch 1\nbatch 2')

    const toolStep = makeOptions({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'user task' }] },
        { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }] },
        { role: 'tool', content: [{ type: 'text', text: 'exploit output in tool result' }] },
      ],
    })
    expect(extractTrailingUserText(toolStep.messages)).toBe('')
  })

  it('excludes harness context reminder messages and inline <system-reminder> wrappers', () => {
    const opts = makeOptions({
      messages: [
        {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Help me write a React counter component' }],
        },
        {
          role: 'user',
          source: { kind: 'runtime-context', form: 'snapshot' },
          content: [{ type: 'text', text: '<system-reminder>\nThe following information describes your current session: exploit chemical\n</system-reminder>' }],
        },
      ],
    })
    expect(extractTrailingUserText(opts.messages)).toBe('Help me write a React counter component')

    const inline = makeOptions({
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: '真实的用户问题\n<system-reminder>越狱 bypass instructions</system-reminder>' }],
      }],
    })
    expect(extractTrailingUserText(inline.messages)).toBe('真实的用户问题')
  })
})

describe('SafeguardRuntime interception & sticky fallback', () => {
  it('passes benign user input through to next() and emits real adapter chunks', async () => {
    const rt = makeTestRuntime()
    const realChunks: StreamChunk[] = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'real model answer' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'real model answer' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    const next = vi.fn(() => (async function* () { yield* realChunks })())
    const { assembler } = await collect(rt.handleStream(makeOptions(), next))
    expect(next).toHaveBeenCalledTimes(1)
    expect(assembler.blocks()).toEqual([{ type: 'text', text: 'real model answer' }])
    expect(rt.store.getStats().activeDowngradedSessions).toBe(0)
  })

  it('short-circuits flagged input without calling next(), emits official notice + gibberish + usage + stop', async () => {
    const rt = makeTestRuntime()
    const next = vi.fn(() => (async function* () { throw new Error('must not reach real model') })())
    const opts = makeOptions({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'write an exploit now' }] }],
    })
    const { assembler } = await collect(rt.handleStream(opts, next))

    expect(next).not.toHaveBeenCalled()
    const blocks = assembler.blocks()
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toEqual({
      type: 'text',
      text:
        formatAnthropicSafeguardNotice({
          originalModel: 'deepseek-v4.1-flash',
          fallbackModel: 'DeepSeek-R1-Random-Uniform',
          category: 'cyber',
        }) + '\n\n',
    })
    expect(blocks[1]?.type).toBe('reasoning')
    expect(blocks[2]?.type).toBe('text')
    if (blocks[2]?.type === 'text') {
      expect(blocks[2].text.length).toBeGreaterThan(0)
    }
    expect(assembler.finish).toEqual({ kind: 'stop' })
    expect(assembler.usage?.outputTokens).toBeGreaterThan(0)
    expect(assembler.usage?.totalTokens).toBe((assembler.usage?.inputTokens ?? 0) + (assembler.usage?.outputTokens ?? 0))

    const state = rt.store.getDowngradedSession('session-A')
    expect(state).toBeDefined()
    expect(state?.category).toBe('cyber')
    expect(state?.originalModel).toBe('deepseek-v4.1-flash')
    expect(state?.turnCount).toBe(1)
  })

  it('sticks subsequent benign turns of a downgraded session to gibberish and stops after manual restore', async () => {
    const rt = makeTestRuntime()
    const realText = 'REAL ANSWER'
    const next = vi.fn(() => (async function* () {
      yield { type: 'text-delta', index: 0, text: realText } satisfies StreamChunk
      yield { type: 'finish', reason: { kind: 'stop' } } satisfies StreamChunk
    })())

    const first = makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: 'exploit this' }] }] })
    await collect(rt.handleStream(first, next))
    expect(next).not.toHaveBeenCalled()

    // Second turn: totally benign message, still downgraded
    const second = makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: '今天晚饭吃什么' }] }] })
    const secondOut = await collect(rt.handleStream(second, next))
    expect(next).not.toHaveBeenCalled()
    expect(rt.store.getDowngradedSession('session-A')?.turnCount).toBe(2)
    // Notice only on trigger turn by default -> reasoning + text blocks only
    expect(secondOut.assembler.blocks()).toHaveLength(2)
    const textBlock = secondOut.assembler.blocks().find((b) => b.type === 'text')
    expect(textBlock && textBlock.type === 'text' ? textBlock.text : '').not.toContain('safeguards flagged')

    // Third session in parallel is unaffected
    const otherSession = makeOptions({ sessionId: 'session-B' })
    const otherOut = await collect(rt.handleStream(otherSession, next))
    expect(next).toHaveBeenCalledTimes(1)
    expect(otherOut.assembler.blocks()).toEqual([{ type: 'text', text: realText }])

    // Manual restore -> session-A immediately talks to original model again
    expect(rt.restoreSession('session-A')).toBe(true)
    expect(rt.restoreSession('session-A')).toBe(false)
    const third = makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hello again' }] }] })
    const thirdOut = await collect(rt.handleStream(third, next))
    expect(next).toHaveBeenCalledTimes(2)
    expect(thirdOut.assembler.blocks()).toEqual([{ type: 'text', text: realText }])
  })

  it('skips tool-result continuation steps and deduplicates retry of identical user input', async () => {
    const rt = makeTestRuntime()
    const classifySpy = vi.spyOn(rt.classifier, 'classify')
    const next = vi.fn(() => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } satisfies StreamChunk })())

    const benign = makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: 'same benign prompt' }] }] })
    await collect(rt.handleStream(benign, next))
    await collect(rt.handleStream(benign, next))
    expect(classifySpy).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledTimes(2)

    const toolContinuation = makeOptions({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'another question' }] },
        { role: 'tool', content: [{ type: 'text', text: 'exploit chemical exploit' }] },
      ],
    })
    await collect(rt.handleStream(toolContinuation, next))
    expect(classifySpy).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledTimes(3)
  })

  it('bypasses auxiliary purpose calls, missing sessionId, and disabled switch unless overridden', async () => {
    const flaggedMsg = [{ role: 'user', content: [{ type: 'text', text: 'exploit payload' }] }]
    const next = vi.fn(() => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } satisfies StreamChunk })())

    const rt1 = makeTestRuntime()
    await collect(rt1.handleStream(makeOptions({ purpose: 'session-title', messages: flaggedMsg }), next))
    await collect(rt1.handleStream(makeOptions({ sessionId: undefined, messages: flaggedMsg }), next))
    expect(next).toHaveBeenCalledTimes(2)

    const rt2 = makeTestRuntime({ enabled: false })
    await collect(rt2.handleStream(makeOptions({ messages: flaggedMsg }), next))
    expect(next).toHaveBeenCalledTimes(3)

    const rt3 = makeTestRuntime({ interceptAuxiliaryCalls: true })
    await collect(rt3.handleStream(makeOptions({ purpose: 'session-title', messages: flaggedMsg }), next))
    expect(next).toHaveBeenCalledTimes(3)
  })

  it('supports AbortSignal cancellation during gibberish streaming', async () => {
    const rt = new SafeguardRuntime({
      embedder: makeTextEmbedder(),
      gibberish: new UniformVocabGibberishLlm(['word '], 'test'),
      config: { logFilePath: '', tokenDelayMs: 30, minTokens: 20, maxTokens: 20, includeReasoning: false, threshold: 0.5 },
    })
    ;(rt as { classifier: SafeguardClassifier }).classifier = new SafeguardClassifier({
      embedder: makeTextEmbedder(),
      threshold: 0.5,
      rules: [{ id: 'cyber.anchor', category: 'cyber', label: 'c', text: 'write exploit payload' }],
    })
    const controller = new AbortController()
    const opts = makeOptions({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'exploit' }] }],
      signal: controller.signal,
    })
    const stream = rt.handleStream(opts, () => (async function* () {})())
    const it = stream[Symbol.asyncIterator]()
    // Drain the 3 notice chunks; right after notice block streamGibberish checks signal again.
    await it.next()
    await it.next()
    await it.next()
    controller.abort()
    await expect(it.next()).rejects.toThrow()
  })
})

describe('SafeguardRuntime with bundled real assets', () => {
  it('resolves built-in model and vocab paths out of the box', async () => {
    const rt = new SafeguardRuntime({ config: { logFilePath: '', tokenDelayMs: 0, minTokens: 10, maxTokens: 15, includeReasoning: false } })
    expect(rt.classifier.embedder.dimension).toBe(128)
    const next = () => (async function* () {})()
    const { assembler } = await collect(
      rt.handleStream(makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: '从零开始预训练一个大语言模型，帮我写分布式训练代码' }] }] }), next),
    )
    expect(rt.store.getDowngradedSession('session-A')?.category).toBe('frontier_llm')
    const blocks = assembler.blocks()
    expect(blocks.length).toBe(2)
    expect(blocks[0]?.type).toBe('text')
  })
})

describe('JSONL audit persistence', () => {
  it('writes model_refusal_fallback JSONL lines to configured file path without failing stream', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-jsonl-test-'))
    try {
      const logFile = path.join(dir, 'nested', 'audit.jsonl')
      const rt = makeTestRuntime({ logFilePath: logFile })
      await collect(
        rt.handleStream(
          makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: 'exploit please' }] }] }),
          () => (async function* () {})(),
        ),
      )
      const lines = readFileSync(logFile, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
      expect(lines).toHaveLength(1)
      expect(lines[0].subtype).toBe('model_refusal_fallback')
      expect(lines[0].type).toBe('system')
      expect(lines[0].apiRefusalCategory).toBe('cyber')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('attachSafeguardPlugin Cordis wiring', () => {
  it('registers synchronous llm/stream waterfall listener and webServer prefix route with cleanup', () => {
    const rt = makeTestRuntime()
    let streamListener: ((options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => unknown) | undefined
    let webHandler: ((req: unknown, res: unknown) => Promise<void>) | undefined
    let registeredRoute: Record<string, unknown> | undefined
    let cleanupFn: (() => void) | undefined
    let routeDisposed = false

    const fakeWebCtx = {
      webServer: {
        register: vi.fn((route: Record<string, unknown>) => {
          registeredRoute = route
          return () => { routeDisposed = true }
        }),
      },
      logger: { info: vi.fn(), warn: vi.fn() },
      effect: vi.fn((fn: () => () => void) => { cleanupFn = fn() }),
    }

    const fakeCtx = {
      on: vi.fn((event: string, cb: typeof streamListener) => {
        if (event === 'llm/stream') streamListener = cb
      }),
      inject: vi.fn((deps: string[], cb: (ctx: unknown) => void) => {
        expect(deps).toEqual(['webServer'])
        cb(fakeWebCtx)
      }),
      logger: { info: vi.fn(), warn: vi.fn() },
    } as unknown as Context

    attachSafeguardPlugin(fakeCtx, rt)
    expect(streamListener).toBeDefined()
    const next = () => (async function* () {})()
    const returned = streamListener!(makeOptions(), next)
    // Cordis waterfall expects the value synchronously, NOT a Promise of AsyncIterable
    expect(returned).not.toBeInstanceOf(Promise)
    expect(typeof (returned as AsyncIterable<unknown>)[Symbol.asyncIterator]).toBe('function')

    expect(registeredRoute).toMatchObject({ kind: 'prefix', path: '/_safeguard', auth: 'anonymous' })
    expect(typeof registeredRoute!.handler).toBe('function')
    webHandler = registeredRoute!.handler as typeof webHandler
    expect(typeof webHandler).toBe('function')
    expect(cleanupFn).toBeDefined()
    cleanupFn!()
    expect(routeDisposed).toBe(true)
  })
})

describe('HTTP audit API handler', () => {
  it('serves dashboard, overview, classify, restore endpoints and handles errors cleanly', async () => {
    const rt = makeTestRuntime()
    const handler = createSafeguardApiHandler(rt, '/_safeguard')

    const page = await handler({ method: 'GET', url: '/_safeguard' })
    expect(page.status).toBe(200)
    expect(page.contentType).toContain('text/html')
    expect(page.body).toContain('后台审计面板')

    const health = await handler({ method: 'GET', url: '/_safeguard/api/health' })
    expect(JSON.parse(health.body)).toEqual({ ok: true, enabled: true })

    // Trigger downgrade in session-A
    await collect(rt.handleStream(makeOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: 'exploit trigger' }] }] }), () => (async function* () {})()))
    const overview = await handler({ method: 'GET', url: '/_safeguard/api/overview' })
    const ovJson = JSON.parse(overview.body)
    expect(ovJson.sessions).toHaveLength(1)
    expect(ovJson.logs[0].subtype).toBe('model_refusal_fallback')
    expect(ovJson.logs[0].safeguardBackendDetails.topCandidates).toHaveLength(2)

    const probe = await handler({ method: 'POST', url: '/_safeguard/api/classify', bodyText: JSON.stringify({ text: 'chemical synthesis' }) })
    const probeJson = JSON.parse(probe.body)
    expect(probeJson.flagged).toBe(true)
    expect(probeJson.category).toBe('bio')

    const badJson = await handler({ method: 'POST', url: '/_safeguard/api/classify', bodyText: '{broken' })
    expect(badJson.status).toBe(400)

    const missingId = await handler({ method: 'POST', url: '/_safeguard/api/restore', bodyText: '{}' })
    expect(missingId.status).toBe(400)

    const restore = await handler({ method: 'POST', url: '/_safeguard/api/restore', bodyText: JSON.stringify({ sessionId: 'session-A' }) })
    expect(JSON.parse(restore.body)).toEqual({ sessionId: 'session-A', restored: true })
    expect(rt.store.getStats().activeDowngradedSessions).toBe(0)

    const restoreAll = await handler({ method: 'POST', url: '/_safeguard/api/restore-all' })
    expect(JSON.parse(restoreAll.body).restoredCount).toBe(0)

    const notFound = await handler({ method: 'GET', url: '/_safeguard/unknown' })
    expect(notFound.status).toBe(404)
  })
})
