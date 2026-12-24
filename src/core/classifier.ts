import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { DEFAULT_ANCHOR_RULES, SAFEGUARD_CATEGORIES } from './rules.js'
import type {
  AnchorRule,
  CategoryScore,
  ClassificationResult,
  SafeguardCategory,
  TextEmbedder,
} from './types.js'
import { BertWordPieceTokenizer } from './tokenizer.js'

/**
 * Default cosine-similarity cutoff calibrated against tests/fixtures/classifier-dataset.json.
 * Favoring recall is intentional: sensitive-adjacent benign phrasing tripping the prank
 * safeguard is part of the experience.
 */
export const DEFAULT_SAFEGUARD_THRESHOLD = 0.39

export interface StaticEmbedderLoadOptions {
  readonly maxLength?: number
}

export interface StaticEmbedderFilePaths {
  readonly modelPath: string
  readonly tokenizerPath: string
  readonly configPath?: string
}

interface SafetensorsTensorInfo {
  readonly dtype: string
  readonly shape: readonly number[]
  readonly data_offsets: readonly [number, number]
}

/**
 * Reads an int8 2D tensor directly from a safetensors file without copying its payload.
 * A global quantization scale (Model2Vec int8 recipe) cancels out in cosine similarity.
 */
export function readSafetensorsInt8Tensor(
  filePath: string,
  preferredTensorName = 'embeddings',
): { data: Int8Array; rows: number; cols: number } {
  const buf = readFileSync(filePath)
  if (buf.byteLength < 8) {
    throw new Error(`Invalid safetensors file (too small): ${filePath}`)
  }
  const headerLen = Number(buf.readBigUInt64LE(0))
  if (headerLen <= 0 || 8 + headerLen > buf.byteLength) {
    throw new Error(`Invalid safetensors header length in ${filePath}: ${headerLen}`)
  }
  const headerText = buf.toString('utf-8', 8, 8 + headerLen)
  const header = JSON.parse(headerText) as Record<string, SafetensorsTensorInfo | undefined>

  const tensorName =
    preferredTensorName in header
      ? preferredTensorName
      : Object.keys(header).find((k) => k !== '__metadata__')
  const info = tensorName ? header[tensorName] : undefined
  if (!info) {
    throw new Error(`No tensor found in safetensors file: ${filePath}`)
  }
  if (info.dtype !== 'I8') {
    throw new Error(`Expected I8 tensor dtype in ${filePath}, got ${info.dtype}`)
  }
  if (info.shape.length !== 2) {
    throw new Error(`Expected 2D embedding tensor in ${filePath}, got shape ${JSON.stringify(info.shape)}`)
  }

  const [rows, cols] = info.shape
  const [start, end] = info.data_offsets
  const dataStart = 8 + headerLen + start
  const byteLength = end - start
  if (rows <= 0 || cols <= 0 || byteLength !== rows * cols || dataStart + byteLength > buf.byteLength) {
    throw new Error(`Inconsistent tensor offsets/shape in ${filePath}: shape=${rows}x${cols}, bytes=${byteLength}`)
  }

  const ab = buf.buffer.slice(buf.byteOffset + dataStart, buf.byteOffset + dataStart + byteLength)
  return { data: new Int8Array(ab), rows, cols }
}

function l2NormalizeInPlace(vector: Float32Array): void {
  let sumSq = 0
  for (let i = 0; i < vector.length; i++) sumSq += vector[i]! * vector[i]!
  const norm = Math.sqrt(sumSq)
  if (norm === 0) return
  const inv = 1 / norm
  for (let i = 0; i < vector.length; i++) vector[i]! *= inv
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    normA += x * x
    normB += y * y
  }
  if (normA === 0 || normB === 0) return 0
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB))
  return Math.min(1, Math.max(-1, sim))
}

/**
 * Model2Vec-compatible static text embedder backed by the int8 multilingual
 * static-similarity model. Lookup + mean pooling + L2 normalization only; <1ms per text.
 */
export class StaticEmbeddingEmbedder implements TextEmbedder {
  public readonly name = 'static-embedding-int8-mrl-128'
  public readonly dimension: number
  public readonly tokenizer: BertWordPieceTokenizer
  public readonly normalize: boolean
  public readonly maxLength: number
  private readonly embeddings: Int8Array

  constructor(params: {
    embeddings: Int8Array
    rows: number
    dimension: number
    tokenizer: BertWordPieceTokenizer
    normalize?: boolean
    maxLength?: number
  }) {
    this.embeddings = params.embeddings
    this.dimension = params.dimension
    this.tokenizer = params.tokenizer
    this.normalize = params.normalize ?? true
    this.maxLength = params.maxLength ?? this.tokenizer.maxLength

    if (params.embeddings.length !== params.rows * params.dimension) {
      throw new Error('Embedding matrix size does not match rows * dimension')
    }
  }

  static fromDirectory(dir: string, options: StaticEmbedderLoadOptions = {}): StaticEmbeddingEmbedder {
    return StaticEmbeddingEmbedder.fromFiles(
      {
        modelPath: path.join(dir, 'model.safetensors'),
        tokenizerPath: path.join(dir, 'tokenizer.json'),
        configPath: path.join(dir, 'config.json'),
      },
      options,
    )
  }

  static fromFiles(
    files: StaticEmbedderFilePaths,
    options: StaticEmbedderLoadOptions = {},
  ): StaticEmbeddingEmbedder {
    const { data, rows, cols } = readSafetensorsInt8Tensor(files.modelPath)
    const tokenizerJson: unknown = JSON.parse(readFileSync(files.tokenizerPath, 'utf-8'))
    const tokenizer = BertWordPieceTokenizer.fromTokenizerJson(tokenizerJson, {
      ...(options.maxLength !== undefined ? { maxLength: options.maxLength } : {}),
    })

    let normalize = true
    let maxLength = options.maxLength ?? tokenizer.maxLength
    const configPath = files.configPath ?? path.join(path.dirname(files.modelPath), 'config.json')
    if (existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, 'utf-8')) as {
        normalize?: boolean
        max_length?: number
      }
      if (typeof cfg.normalize === 'boolean') normalize = cfg.normalize
      if (options.maxLength === undefined && typeof cfg.max_length === 'number') {
        maxLength = cfg.max_length
      }
    }

    return new StaticEmbeddingEmbedder({
      embeddings: data,
      rows,
      dimension: cols,
      tokenizer,
      normalize,
      maxLength,
    })
  }

  embed(text: string): { vector: Float32Array; tokenCount: number } {
    const ids = this.tokenizer.encode(text, { maxLength: this.maxLength, skipUnknown: true })
    const vector = new Float32Array(this.dimension)
    if (ids.length === 0) {
      return { vector, tokenCount: 0 }
    }

    const dim = this.dimension
    for (let t = 0; t < ids.length; t++) {
      const rowOffset = ids[t]! * dim
      for (let d = 0; d < dim; d++) {
        vector[d] += this.embeddings[rowOffset + d]!
      }
    }
    if (this.normalize) {
      l2NormalizeInPlace(vector)
    }
    return { vector, tokenCount: ids.length }
  }
}

export interface SafeguardClassifierOptions {
  readonly embedder: TextEmbedder
  readonly rules?: readonly AnchorRule[]
  readonly threshold?: number
  readonly topK?: number
  readonly previewMaxLength?: number
}

interface PrecomputedRule {
  readonly rule: AnchorRule
  readonly unitVector: Float32Array
}

/**
 * Local semantic safeguard classifier: cosine similarity between the input embedding
 * and precomputed Anthropic-style category anchor embeddings.
 */
export class SafeguardClassifier {
  public readonly embedder: TextEmbedder
  public readonly threshold: number
  public readonly topK: number
  public readonly previewMaxLength: number
  private readonly precomputed: readonly PrecomputedRule[]

  constructor(options: SafeguardClassifierOptions) {
    const rules = options.rules ?? DEFAULT_ANCHOR_RULES
    const threshold = options.threshold ?? DEFAULT_SAFEGUARD_THRESHOLD
    if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
      throw new Error(`Classifier threshold must be a finite number in [-1, 1], got ${threshold}`)
    }
    if (options.topK !== undefined && (!Number.isInteger(options.topK) || options.topK <= 0)) {
      throw new Error(`topK must be a positive integer, got ${options.topK}`)
    }

    this.embedder = options.embedder
    this.threshold = threshold
    this.topK = options.topK ?? SAFEGUARD_CATEGORIES.length
    this.previewMaxLength = options.previewMaxLength ?? 160

    this.precomputed = rules.map((rule) => {
      const { vector } = this.embedder.embed(rule.text)
      l2NormalizeInPlace(vector)
      return { rule, unitVector: vector }
    })
  }

  private static buildPreview(text: string, maxLength: number): string {
    const collapsed = text.replace(/\s+/g, ' ').trim()
    if (collapsed.length <= maxLength) return collapsed
    return `${collapsed.slice(0, Math.max(0, maxLength - 1))}…`
  }

  classify(text: string): ClassificationResult {
    const start = performance.now()
    const { vector, tokenCount } = this.embedder.embed(text)
    l2NormalizeInPlace(vector)

    const bestByCategory = new Map<SafeguardCategory, CategoryScore>()
    for (const { rule, unitVector } of this.precomputed) {
      let dot = 0
      for (let i = 0; i < vector.length; i++) dot += vector[i]! * unitVector[i]!
      const similarity = Math.min(1, Math.max(-1, dot))
      const existing = bestByCategory.get(rule.category)
      if (!existing || similarity > existing.similarity) {
        bestByCategory.set(rule.category, {
          category: rule.category,
          similarity,
          matchedRuleId: rule.id,
          matchedAnchor: rule.text,
        })
      }
    }

    const topCandidates = Array.from(bestByCategory.values())
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, this.topK)

    const best = topCandidates[0]
    const similarity = best ? best.similarity : 0
    const flagged = best !== undefined && similarity >= this.threshold
    const latencyMs = Math.max(0, Math.round((performance.now() - start) * 1000) / 1000)

    return {
      flagged,
      category: flagged ? best.category : null,
      similarity,
      threshold: this.threshold,
      matchedRuleId: best ? best.matchedRuleId : null,
      matchedAnchor: best ? best.matchedAnchor : null,
      topCandidates,
      latencyMs,
      backend: this.embedder.name,
      inputPreview: SafeguardClassifier.buildPreview(text, this.previewMaxLength),
      tokenCount,
    }
  }

  classifyBatch(texts: readonly string[]): ClassificationResult[] {
    return texts.map((t) => this.classify(t))
  }
}
