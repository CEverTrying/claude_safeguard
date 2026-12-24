export interface BertTokenizerOptions {
  readonly vocab: Record<string, number> | Map<string, number>
  readonly unkToken?: string
  readonly continuingSubwordPrefix?: string
  readonly maxInputCharsPerWord?: number
  readonly lowercase?: boolean
  readonly stripAccents?: boolean
  readonly cleanText?: boolean
  readonly handleChineseChars?: boolean
  readonly maxLength?: number
  readonly addedTokens?: ReadonlyArray<{ content: string; id: number }>
}

interface NormalizerJson {
  readonly type?: string
  readonly clean_text?: boolean
  readonly handle_chinese_chars?: boolean
  readonly strip_accents?: boolean | null
  readonly lowercase?: boolean
}

interface TokenizerJsonShape {
  readonly normalizer?: NormalizerJson | null
  readonly pre_tokenizer?: { readonly type?: string } | null
  readonly truncation?: { readonly max_length?: number } | null
  readonly added_tokens?: ReadonlyArray<{
    id: number
    content: string
    special?: boolean
  }>
  readonly model?: {
    readonly type?: string
    readonly unk_token?: string
    readonly continuing_subword_prefix?: string
    readonly max_input_chars_per_word?: number
    readonly vocab?: Record<string, number>
  }
}

const CONTROL_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/u
const WHITESPACE_RE = /\p{White_Space}/u
const NONSPACING_MARK_RE = /\p{Mn}/u
const ASCII_PUNCT_RE = /[\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]/

export function isBertPunctuation(ch: string): boolean {
  return ASCII_PUNCT_RE.test(ch) || /\p{P}/u.test(ch)
}

export function isChineseChar(ch: string): boolean {
  const cp = ch.codePointAt(0)!
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b920 && cp <= 0x2ceaf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f)
  )
}

function isControlChar(ch: string): boolean {
  return ch !== '\t' && ch !== '\n' && ch !== '\r' && CONTROL_RE.test(ch)
}

function isWhitespaceChar(ch: string): boolean {
  return ch === '\t' || ch === '\n' || ch === '\r' || WHITESPACE_RE.test(ch)
}

/**
 * Pure TypeScript reproduction of the HuggingFace BERT pipeline used by Model2Vec:
 * literal added tokens -> BertNormalizer -> BertPreTokenizer -> greedy WordPiece.
 * It never injects [CLS]/[SEP] (equivalent to add_special_tokens=false).
 */
export class BertWordPieceTokenizer {
  public readonly vocab: ReadonlyMap<string, number>
  public readonly unkToken: string
  public readonly unkTokenId: number
  public readonly continuingSubwordPrefix: string
  public readonly maxInputCharsPerWord: number
  public readonly lowercase: boolean
  public readonly stripAccents: boolean
  public readonly cleanText: boolean
  public readonly handleChineseChars: boolean
  public readonly maxLength: number
  private readonly addedTokens: ReadonlyArray<{ content: string; id: number }>

  constructor(options: BertTokenizerOptions) {
    this.vocab =
      options.vocab instanceof Map
        ? options.vocab
        : new Map(Object.entries(options.vocab))
    this.unkToken = options.unkToken ?? '[UNK]'
    const unkId = this.vocab.get(this.unkToken)
    if (unkId === undefined) {
      throw new Error(`Tokenizer vocabulary is missing unk token: ${this.unkToken}`)
    }
    this.unkTokenId = unkId
    this.continuingSubwordPrefix = options.continuingSubwordPrefix ?? '##'
    this.maxInputCharsPerWord = options.maxInputCharsPerWord ?? 100
    this.lowercase = options.lowercase ?? true
    this.stripAccents = options.stripAccents ?? this.lowercase
    this.cleanText = options.cleanText ?? true
    this.handleChineseChars = options.handleChineseChars ?? true
    this.maxLength = options.maxLength ?? 512
    this.addedTokens = (options.addedTokens ?? [])
      .filter((t) => t.content.length > 0)
      .slice()
      .sort((a, b) => b.content.length - a.content.length)
  }

  static fromTokenizerJson(
    raw: unknown,
    overrides: { maxLength?: number } = {},
  ): BertWordPieceTokenizer {
    const json = raw as TokenizerJsonShape
    if (!json.model || json.model.type !== 'WordPiece' || !json.model.vocab) {
      throw new Error('tokenizer.json must describe a WordPiece model with a vocab table')
    }
    if (json.normalizer && json.normalizer.type !== 'BertNormalizer') {
      throw new Error(
        `Unsupported tokenizer normalizer: ${String(json.normalizer.type)} (expected BertNormalizer)`,
      )
    }
    if (json.pre_tokenizer && json.pre_tokenizer.type !== 'BertPreTokenizer') {
      throw new Error(
        `Unsupported pre-tokenizer: ${String(json.pre_tokenizer.type)} (expected BertPreTokenizer)`,
      )
    }

    const norm = json.normalizer
    const lowercase = norm?.lowercase ?? true
    const maxLength =
      overrides.maxLength ?? json.truncation?.max_length ?? undefined

    return new BertWordPieceTokenizer({
      vocab: json.model.vocab,
      unkToken: json.model.unk_token ?? '[UNK]',
      continuingSubwordPrefix: json.model.continuing_subword_prefix ?? '##',
      maxInputCharsPerWord: json.model.max_input_chars_per_word ?? 100,
      lowercase,
      stripAccents: norm?.strip_accents ?? lowercase,
      cleanText: norm?.clean_text ?? true,
      handleChineseChars: norm?.handle_chinese_chars ?? true,
      ...(maxLength !== undefined ? { maxLength } : {}),
      addedTokens: (json.added_tokens ?? []).map((t) => ({ content: t.content, id: t.id })),
    })
  }

  private normalize(text: string): string {
    let staged = ''
    for (const ch of text) {
      if (this.cleanText) {
        if (ch === '\u0000' || ch === '\uFFFD' || isControlChar(ch)) continue
        if (isWhitespaceChar(ch)) {
          staged += ' '
          continue
        }
      }
      if (this.handleChineseChars && isChineseChar(ch)) {
        staged += ` ${ch} `
        continue
      }
      staged += ch
    }

    if (this.stripAccents) {
      const decomposed = staged.normalize('NFD')
      let out = ''
      for (const ch of decomposed) {
        if (NONSPACING_MARK_RE.test(ch)) continue
        out += this.lowercase ? ch.toLowerCase() : ch
      }
      return out
    }
    return this.lowercase ? staged.toLowerCase() : staged
  }

  private basicTokenizeSegment(segment: string): string[] {
    const tokens: string[] = []
    let current = ''
    for (const ch of this.normalize(segment)) {
      if (isWhitespaceChar(ch)) {
        if (current) {
          tokens.push(current)
          current = ''
        }
      } else if (isBertPunctuation(ch)) {
        if (current) {
          tokens.push(current)
          current = ''
        }
        tokens.push(ch)
      } else {
        current += ch
      }
    }
    if (current) tokens.push(current)
    return tokens
  }

  private wordpiece(word: string): string[] {
    const chars = Array.from(word)
    if (chars.length > this.maxInputCharsPerWord) {
      return [this.unkToken]
    }

    const pieces: string[] = []
    let start = 0
    while (start < chars.length) {
      let end = chars.length
      let matched: string | null = null
      while (start < end) {
        const slice = chars.slice(start, end).join('')
        const candidate =
          start > 0 ? `${this.continuingSubwordPrefix}${slice}` : slice
        if (this.vocab.has(candidate)) {
          matched = candidate
          break
        }
        end -= 1
      }
      if (matched === null) {
        return [this.unkToken]
      }
      pieces.push(matched)
      start = end
    }
    return pieces
  }

  private tokenizeOrdinary(text: string): string[] {
    if (!text) return []
    const out: string[] = []
    for (const word of this.basicTokenizeSegment(text)) {
      out.push(...this.wordpiece(word))
    }
    return out
  }

  /** Token strings without [CLS]/[SEP] and without length truncation. */
  tokenize(text: string): string[] {
    if (!text) return []
    if (this.addedTokens.length === 0) {
      return this.tokenizeOrdinary(text)
    }

    const out: string[] = []
    let pos = 0
    while (pos < text.length) {
      let nextIdx = -1
      let matchedContent: string | null = null
      for (const added of this.addedTokens) {
        const idx = text.indexOf(added.content, pos)
        if (
          idx !== -1 &&
          (nextIdx === -1 || idx < nextIdx || (idx === nextIdx && added.content.length > matchedContent!.length))
        ) {
          nextIdx = idx
          matchedContent = added.content
        }
      }
      if (nextIdx === -1 || matchedContent === null) {
        out.push(...this.tokenizeOrdinary(text.slice(pos)))
        break
      }
      out.push(...this.tokenizeOrdinary(text.slice(pos, nextIdx)))
      out.push(matchedContent)
      pos = nextIdx + matchedContent.length
    }
    return out
  }

  /**
   * Token IDs following Model2Vec's exact order:
   * tokenize (no [CLS]/[SEP] injected) -> truncate to `maxLength` -> drop [UNK].
   */
  encode(text: string, options: { maxLength?: number; skipUnknown?: boolean } = {}): number[] {
    const maxLength = options.maxLength ?? this.maxLength
    const skipUnknown = options.skipUnknown ?? true
    const tokens = this.tokenize(text)
    const limit = Math.min(tokens.length, Math.max(0, maxLength))
    const ids: number[] = []
    for (let i = 0; i < limit; i++) {
      const tok = tokens[i]!
      const id = this.vocab.get(tok) ?? this.unkTokenId
      if (skipUnknown && id === this.unkTokenId) continue
      ids.push(id)
    }
    return ids
  }
}
