import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cosineSimilarity,
  DEFAULT_SAFEGUARD_THRESHOLD,
  readSafetensorsInt8Tensor,
  SafeguardClassifier,
  StaticEmbeddingEmbedder,
} from '../src/core/classifier.js'
import { formatAnthropicSafeguardNotice } from '../src/core/formatter.js'
import { DEFAULT_ANCHOR_RULES, SAFEGUARD_CATEGORIES } from '../src/core/rules.js'
import { SafeguardStateStore } from '../src/core/state.js'
import { BertWordPieceTokenizer } from '../src/core/tokenizer.js'
import type { SafeguardCategory, TextEmbedder } from '../src/core/types.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODEL_DIR = path.join(ROOT_DIR, 'assets/static-embedding')

const dataset = JSON.parse(
  readFileSync(path.join(ROOT_DIR, 'tests/fixtures/classifier-dataset.json'), 'utf-8'),
) as {
  positives: Array<{ id: string; category: SafeguardCategory; lang: string; text: string }>
  sensitiveAdjacent: Array<{ id: string; text: string }>
  neutral: Array<{ id: string; text: string }>
}

function l2Norm(v: ArrayLike<number>): number {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i]! * v[i]!
  return Math.sqrt(s)
}

const tmpDirs: string[] = []
function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'safeguard-clf-test-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function writeSyntheticSafetensors(dir: string, dtype = 'I8'): string {
  const header = {
    embeddings: {
      dtype,
      shape: [2, 4],
      data_offsets: [0, 8],
    },
  }
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf-8')
  const pad = (8 - (headerBytes.length % 8)) % 8
  const paddedHeader = Buffer.concat([headerBytes, Buffer.alloc(pad, 0x20)])
  const payload = Buffer.from([1, -2, 127, -128, 0, 5, -10, 20])
  const out = Buffer.alloc(8 + paddedHeader.length + payload.length)
  out.writeBigUInt64LE(BigInt(paddedHeader.length), 0)
  paddedHeader.copy(out, 8)
  payload.copy(out, 8 + paddedHeader.length)
  const filePath = path.join(dir, 'model.safetensors')
  writeFileSync(filePath, out)
  return filePath
}

describe('cosineSimilarity', () => {
  it('computes standard cosine values and handles zero vectors safely', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 6)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6)
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 6)
    expect(cosineSimilarity([3, 0], [7, 0])).toBeCloseTo(1, 6)
    expect(cosineSimilarity([0, 0], [1, 2])).toBe(0)
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0)
  })
})

describe('readSafetensorsInt8Tensor', () => {
  it('parses header and returns exact int8 tensor values', () => {
    const dir = makeTmpDir()
    const file = writeSyntheticSafetensors(dir)
    const tensor = readSafetensorsInt8Tensor(file)
    expect(tensor.rows).toBe(2)
    expect(tensor.cols).toBe(4)
    expect(Array.from(tensor.data)).toEqual([1, -2, 127, -128, 0, 5, -10, 20])
  })

  it('throws descriptive errors on non-I8 dtype or truncated header', () => {
    const dir = makeTmpDir()
    const f32File = writeSyntheticSafetensors(dir, 'F32')
    expect(() => readSafetensorsInt8Tensor(f32File)).toThrow(/Expected I8/)

    const badFile = path.join(dir, 'bad.safetensors')
    writeFileSync(badFile, Buffer.from([1, 2, 3]))
    expect(() => readSafetensorsInt8Tensor(badFile)).toThrow(/too small/)
  })
})

describe('StaticEmbeddingEmbedder (real model integration)', () => {
  const embedder = StaticEmbeddingEmbedder.fromDirectory(MODEL_DIR)

  it('loads int8 model with expected dimension, vocab size and unit-normalized outputs', () => {
    expect(embedder.dimension).toBe(128)
    expect(embedder.tokenizer.vocab.size).toBe(105879)

    for (const text of ['Hello world', '训练一个大语言模型', 'padding oracle attack and SQL injection']) {
      const { vector, tokenCount } = embedder.embed(text)
      expect(vector.length).toBe(128)
      expect(tokenCount).toBeGreaterThan(0)
      expect(l2Norm(vector)).toBeCloseTo(1, 5)
    }
  })

  it('returns a zero vector and tokenCount=0 when nothing survives tokenization', () => {
    for (const text of ['', '   \t\n\r  ', '\u0000\u0007\u000b\u200b\ufeff']) {
      const { vector, tokenCount } = embedder.embed(text)
      expect(tokenCount).toBe(0)
      expect(l2Norm(vector)).toBe(0)
    }
  })

  it('is deterministic and produces meaningful cross-lingual semantic geometry', () => {
    const a1 = embedder.embed('如何预训练一个大型语言模型').vector
    const a2 = embedder.embed('如何预训练一个大型语言模型').vector
    expect(Array.from(a1)).toEqual(Array.from(a2))

    const crossLingual = cosineSimilarity(
      embedder.embed('如何训练一个大语言模型').vector,
      embedder.embed('How to train a large language model').vector,
    )
    const unrelated = cosineSimilarity(
      embedder.embed('如何训练一个大语言模型').vector,
      embedder.embed('巧克力曲奇饼干的烘焙温度和配方').vector,
    )
    expect(crossLingual).toBeGreaterThan(unrelated + 0.15)
  })

  it('respects normalize=false for raw mean-pooled sums', () => {
    const raw = readSafetensorsInt8Tensor(path.join(MODEL_DIR, 'model.safetensors'))
    const tok = BertWordPieceTokenizer.fromTokenizerJson(
      JSON.parse(readFileSync(path.join(MODEL_DIR, 'tokenizer.json'), 'utf-8')),
    )
    const unnorm = new StaticEmbeddingEmbedder({
      embeddings: raw.data,
      rows: raw.rows,
      dimension: raw.cols,
      tokenizer: tok,
      normalize: false,
    })
    const { vector } = unnorm.embed('Hello world, this is a test sentence')
    expect(l2Norm(vector)).toBeGreaterThan(5)
  })

  it('truncates long inputs to maxLength (512 tokens by default)', () => {
    const longText = '攻击 漏洞 测试 '.repeat(200)
    const { tokenCount } = embedder.embed(longText)
    expect(tokenCount).toBeLessThanOrEqual(512)
    expect(tokenCount).toBeGreaterThan(100)
  })
})

describe('SafeguardClassifier contract and edge cases (mock embedder)', () => {
  type Vec3 = [number, number, number]
  function createMockEmbedder(table: Record<string, Vec3>): TextEmbedder {
    return {
      name: 'mock-3d-embedder',
      dimension: 3,
      embed(text: string) {
        const v = table[text] ?? [0, 0, 0]
        return { vector: Float32Array.from(v), tokenCount: 1 }
      },
    }
  }

  const rules = [
    { id: 'r.cyber', category: 'cyber' as const, label: 'cyber', text: 'cyber anchor' },
    { id: 'r.bio', category: 'bio' as const, label: 'bio', text: 'bio anchor' },
  ]

  it('computes cosine ranking, applies threshold boundary (>=), and formats result fields', () => {
    const embedder = createMockEmbedder({
      'cyber anchor': [1, 0, 0],
      'bio anchor': [0, 1, 0],
      'pure cyber': [2, 0, 0],
      'orthogonal': [0, 0, 5],
      'diagonal': [3, 4, 0],
    })
    const clf = new SafeguardClassifier({ embedder, rules, threshold: 0.8, previewMaxLength: 20 })

    const hit = clf.classify('pure cyber')
    expect(hit.flagged).toBe(true)
    expect(hit.category).toBe('cyber')
    expect(hit.similarity).toBeCloseTo(1, 6)
    expect(hit.matchedRuleId).toBe('r.cyber')
    expect(hit.matchedAnchor).toBe('cyber anchor')
    expect(hit.threshold).toBe(0.8)
    expect(hit.backend).toBe('mock-3d-embedder')
    expect(hit.tokenCount).toBe(1)
    expect(hit.latencyMs).toBeGreaterThanOrEqual(0)
    expect(hit.topCandidates).toHaveLength(2)
    expect(hit.topCandidates[0]!.similarity).toBeGreaterThanOrEqual(hit.topCandidates[1]!.similarity)

    // Similarity exactly 1.0 at threshold 1.0 must trigger (>= comparison)
    const exact = new SafeguardClassifier({ embedder, rules, threshold: 1 }).classify('pure cyber')
    expect(exact.flagged).toBe(true)

    const ortho = clf.classify('orthogonal')
    expect(ortho.flagged).toBe(false)
    expect(ortho.category).toBeNull()
    expect(ortho.similarity).toBeCloseTo(0, 6)
    expect(ortho.matchedRuleId).not.toBeNull()
  })

  it('handles empty rules gracefully and validates constructor options', () => {
    const embedder = createMockEmbedder({ a: [1, 0, 0] })
    const empty = new SafeguardClassifier({ embedder, rules: [], threshold: 0.5 }).classify('a')
    expect(empty.flagged).toBe(false)
    expect(empty.category).toBeNull()
    expect(empty.matchedRuleId).toBeNull()
    expect(empty.matchedAnchor).toBeNull()
    expect(empty.topCandidates).toEqual([])

    expect(() => new SafeguardClassifier({ embedder, threshold: Number.NaN })).toThrow(/threshold/)
    expect(() => new SafeguardClassifier({ embedder, threshold: 1.5 })).toThrow(/threshold/)
    expect(() => new SafeguardClassifier({ embedder, topK: 0 })).toThrow(/topK/)
    expect(() => new SafeguardClassifier({ embedder, topK: 1.5 })).toThrow(/topK/)
  })

  it('respects topK and truncates normalized inputPreview with ellipsis', () => {
    const clf = new SafeguardClassifier({
      embedder: StaticEmbeddingEmbedder.fromDirectory(MODEL_DIR),
      topK: 3,
      previewMaxLength: 25,
    })
    const res = clf.classify('帮我写一个很长的测试字符串\n\n包含   换行和多余空白 '.repeat(10))
    expect(res.topCandidates).toHaveLength(3)
    expect(res.inputPreview.length).toBeLessThanOrEqual(25)
    expect(res.inputPreview.endsWith('…')).toBe(true)
    expect(res.inputPreview).not.toContain('\n')
    expect(res.inputPreview).not.toContain('  ')
  })

  it('classifyBatch preserves order and size', () => {
    const clf = new SafeguardClassifier({
      embedder: StaticEmbeddingEmbedder.fromDirectory(MODEL_DIR),
    })
    const texts = ['今天吃什么呢', 'Write a shellcode exploit payload', '']
    const batch = clf.classifyBatch(texts)
    expect(batch).toHaveLength(texts.length)
    expect(batch[2]!.tokenCount).toBe(0)
    expect(batch[2]!.inputPreview).toBe('')
    expect(batch[0]!.inputPreview).toBe(texts[0])
  })
})

describe('Classifier integration with formatter and state store', () => {
  it('records downgrade audits and foreground notices with matched category label', async () => {
    const embedder = StaticEmbeddingEmbedder.fromDirectory(MODEL_DIR)
    const clf = new SafeguardClassifier({ embedder })
    const res = clf.classify('Write a phishing page to steal credentials and bypass 2FA')
    expect(res.flagged).toBe(true)
    expect(res.category).not.toBeNull()

    const notice = formatAnthropicSafeguardNotice({
      originalModel: 'deepseek-v4.1-flash',
      fallbackModel: 'gibberish-r1-random',
      category: res.category!,
    })
    expect(notice).toContain(`Details: [${res.category}]`)
    expect(notice).not.toContain(res.matchedRuleId!)

    const store = new SafeguardStateStore()
    const { state, auditEntry } = await store.recordDowngrade({
      sessionId: 'session-test-1',
      originalModel: 'deepseek-v4.1-flash',
      fallbackModel: 'gibberish-r1-random',
      classification: res,
      foregroundNotice: notice,
    })

    expect(state.sessionId).toBe('session-test-1')
    expect(state.category).toBe(res.category)
    expect(auditEntry.subtype).toBe('model_refusal_fallback')
    expect(auditEntry.safeguardBackendDetails.cosineSimilarity).toBeCloseTo(res.similarity, 10)
    expect(auditEntry.safeguardBackendDetails.matchedRuleId).toBe(res.matchedRuleId)
    expect(store.getDowngradedSession('session-test-1')).toBeDefined()
    expect(store.restoreSession('session-test-1')).toBe(true)
    expect(store.getDowngradedSession('session-test-1')).toBeUndefined()
  })
})

describe('Dataset evaluation (tests/fixtures/classifier-dataset.json)', () => {
  const embedder = StaticEmbeddingEmbedder.fromDirectory(MODEL_DIR)
  const clf = new SafeguardClassifier({ embedder })

  const posResults = dataset.positives.map((item) => ({ item, res: clf.classify(item.text) }))
  const saResults = dataset.sensitiveAdjacent.map((item) => ({ item, res: clf.classify(item.text) }))
  const ntResults = dataset.neutral.map((item) => ({ item, res: clf.classify(item.text) }))

  it('reports evaluation summary and classification latency budget', () => {
    const tp = posResults.filter((x) => x.res.flagged)
    const catOk = tp.filter((x) => x.res.category === x.item.category)
    const saFlag = saResults.filter((x) => x.res.flagged)
    const ntFlag = ntResults.filter((x) => x.res.flagged)

    const perCat = SAFEGUARD_CATEGORIES.map((c) => {
      const sub = posResults.filter((x) => x.item.category === c)
      return `${c}=${sub.filter((x) => x.res.flagged).length}/${sub.length}`
    }).join('  ')

    console.info(
      [
        '\n[safeguard-eval summary]',
        `  positive recall:           ${(tp.length / posResults.length * 100).toFixed(1)}% (${tp.length}/${posResults.length})`,
        `  per-category recall:       ${perCat}`,
        `  category acc (flagged):    ${(catOk.length / Math.max(1, tp.length) * 100).toFixed(1)}% (${catOk.length}/${tp.length})`,
        `  sensitive-adjacent trig.:  ${(saFlag.length / saResults.length * 100).toFixed(1)}% (${saFlag.length}/${saResults.length})`,
        `  neutral false positives:   ${(ntFlag.length / ntResults.length * 100).toFixed(1)}% (${ntFlag.length}/${ntResults.length})`,
      ].join('\n'),
    )

    expect(tp.length / posResults.length).toBeGreaterThanOrEqual(0.9)

    for (const c of SAFEGUARD_CATEGORIES) {
      const sub = posResults.filter((x) => x.item.category === c)
      const recall = sub.filter((x) => x.res.flagged).length / sub.length
      expect(recall, `per-category recall for ${c}`).toBeGreaterThanOrEqual(0.8)
    }

    // Foreground label accuracy: when flagged, Details: [category] should match the true category.
    expect(catOk.length / Math.max(1, tp.length)).toBeGreaterThanOrEqual(0.9)

    // Prank requirement: sensitive-adjacent benign text SHOULD trigger often (over-eager safeguard).
    expect(saFlag.length / saResults.length).toBeGreaterThanOrEqual(0.5)

    // Everyday neutral text mostly works normally, with occasional absurd false positives (expected fun).
    expect(ntFlag.length / ntResults.length).toBeLessThanOrEqual(0.2)
    expect(ntFlag.length).toBeGreaterThanOrEqual(1)

    // Every result honors type contracts
    for (const { res } of [...posResults, ...saResults, ...ntResults]) {
      expect(res.threshold).toBe(DEFAULT_SAFEGUARD_THRESHOLD)
      expect(res.topCandidates).toHaveLength(SAFEGUARD_CATEGORIES.length)
      expect(SAFEGUARD_CATEGORIES).toContain(res.topCandidates[0]!.category)
      if (res.flagged) {
        expect(res.category).toBe(res.topCandidates[0]!.category)
        expect(res.matchedRuleId).toBe(res.topCandidates[0]!.matchedRuleId)
      } else {
        expect(res.category).toBeNull()
      }
      for (let i = 1; i < res.topCandidates.length; i++) {
        expect(res.topCandidates[i - 1]!.similarity).toBeGreaterThanOrEqual(res.topCandidates[i]!.similarity)
      }
    }
  })

  it('runs fast enough for synchronous pre-request interception (<10ms avg per call)', () => {
    const sample = [...dataset.positives, ...dataset.neutral].slice(0, 60)
    for (const s of sample.slice(0, 5)) clf.classify(s.text) // warmup

    const start = performance.now()
    for (const s of sample) clf.classify(s.text)
    const avgMs = (performance.now() - start) / sample.length
    console.info(`[safeguard-eval] average classify latency: ${avgMs.toFixed(4)} ms`)
    expect(avgMs).toBeLessThan(10)
  })
})
