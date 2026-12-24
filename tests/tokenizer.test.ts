import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BertWordPieceTokenizer,
  isBertPunctuation,
  isChineseChar,
} from '../src/core/tokenizer.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeSyntheticTokenizer(extra: Partial<ConstructorParameters<typeof BertWordPieceTokenizer>[0]> = {}) {
  const vocab: Record<string, number> = {
    '[UNK]': 0,
    '[PAD]': 1,
    '[CLS]': 2,
    '[SEP]': 3,
    '[MASK]': 4,
    hello: 5,
    ',': 6,
    world: 7,
    '!': 8,
    cafe: 9,
    resume: 10,
    istanbul: 11,
    ab: 12,
    你: 13,
    好: 14,
    '，': 15,
    世: 16,
    界: 17,
    play: 18,
    '##ing': 19,
    '##s': 20,
    un: 21,
    believ: 22,
    '##believ': 29,
    '##able': 23,
    a: 24,
    b: 25,
    c: 26,
    abcd: 28,
  }
  return new BertWordPieceTokenizer({
    vocab,
    addedTokens: [
      { content: '[UNK]', id: 0 },
      { content: '[MASK]', id: 4 },
    ],
    ...extra,
  })
}

describe('character predicates', () => {
  it('classifies ASCII and Unicode punctuation like BertPreTokenizer', () => {
    expect(isBertPunctuation('!')).toBe(true)
    expect(isBertPunctuation('$')).toBe(true) // ASCII range 33..47 is treated as punctuation by BERT
    expect(isBertPunctuation('，')).toBe(true)
    expect(isBertPunctuation('！')).toBe(true)
    expect(isBertPunctuation('中')).toBe(false)
    expect(isBertPunctuation('a')).toBe(false)
  })

  it('classifies CJK ideographs within BERT ranges', () => {
    expect(isChineseChar('你')).toBe(true)
    expect(isChineseChar('龥')).toBe(true)
    expect(isChineseChar('a')).toBe(false)
    expect(isChineseChar('。')).toBe(false)
  })
})

describe('BertWordPieceTokenizer (synthetic vocab)', () => {
  it('lowercases and splits words and punctuation', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('Hello, WORLD!')).toEqual(['hello', ',', 'world', '!'])
  })

  it('strips nonspacing accents via NFD by default', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('Café Résumé')).toEqual(['cafe', 'resume'])
    expect(tok.tokenize('İstanbul')).toEqual(['istanbul'])
  })

  it('can keep accents when stripAccents=false', () => {
    const tok = makeSyntheticTokenizer({ stripAccents: false })
    expect(tok.tokenize('café')).toEqual(['[UNK]'])
  })

  it('removes control, format and replacement characters without splitting words', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('a\u0007b\u0000c\u200b\uFEFFd\uFFFD')).toEqual(['abcd'])
    // Vertical tab U+000B is a control char (Cc): BERT clean_text removes it rather than converting to space.
    expect(tok.tokenize('a\u000bb')).toEqual(['ab'])
  })

  it('converts tabs and newlines to spaces when cleanText=true', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('hello\tworld\n!')).toEqual(['hello', 'world', '!'])
  })

  it('pads CJK characters with spaces so each ideograph becomes its own token', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('你好，世界')).toEqual(['你', '好', '，', '世', '界'])
  })

  it('applies greedy longest-match-first WordPiece with ## prefix', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('playing')).toEqual(['play', '##ing'])
    expect(tok.tokenize('playings')).toEqual(['play', '##ing', '##s'])
    expect(tok.tokenize('unbelievable')).toEqual(['un', '##believ', '##able'])
  })

  it('falls back to [UNK] for unmatchable words and words exceeding maxInputCharsPerWord', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('zzzqqqxyz')).toEqual(['[UNK]'])
    expect(tok.tokenize('a'.repeat(101))).toEqual(['[UNK]'])
  })

  it('handles literal added tokens before normalization', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('hello [MASK] world')).toEqual(['hello', '[MASK]', 'world'])
    expect(tok.encode('hello [MASK] world')).toEqual([5, 4, 7])
  })

  it('encode never injects [CLS]/[SEP], truncates first then filters [UNK]', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.encode('hello world!')).toEqual([5, 7, 8])
    expect(tok.encode('[UNK]')).not.toContain(0)

    // Tokens: ['[UNK]', 'a', 'b', 'c']; maxLength=3 cuts to ['[UNK]', 'a', 'b'], then drops [UNK].
    expect(tok.encode('[UNK] a b c', { maxLength: 3 })).toEqual([24, 25])
    // Same order applies when [UNK] comes from an OOV word instead of a literal added token.
    expect(tok.encode('zzzqqq a b c', { maxLength: 3 })).toEqual([24, 25])
  })

  it('supports empty and whitespace-only inputs without tokens', () => {
    const tok = makeSyntheticTokenizer()
    expect(tok.tokenize('')).toEqual([])
    expect(tok.tokenize(' \t\n  ')).toEqual([])
    expect(tok.encode('   ')).toEqual([])
  })
})

describe('BertWordPieceTokenizer.fromTokenizerJson', () => {
  it('loads the real static-embedding tokenizer.json with BERT config and max_length', () => {
    const raw = JSON.parse(
      readFileSync(path.join(ROOT_DIR, 'assets/static-embedding/tokenizer.json'), 'utf-8'),
    )
    const tok = BertWordPieceTokenizer.fromTokenizerJson(raw)
    expect(tok.maxLength).toBe(512)
    expect(tok.lowercase).toBe(true)
    expect(tok.stripAccents).toBe(true)
    expect(tok.unkTokenId).toBe(100)
    expect(tok.vocab.size).toBe(105879)

    const tokens = tok.tokenize('Hello 你好世界')
    expect(tokens[0]).toBe('hello')
    expect(tokens).toContain('你')
    expect(tokens).toContain('好')
  })

  it('rejects unsupported tokenizer model or normalizer types with clear errors', () => {
    expect(() =>
      BertWordPieceTokenizer.fromTokenizerJson({
        model: { type: 'BPE', vocab: {} },
      }),
    ).toThrow(/WordPiece/)
    expect(() =>
      BertWordPieceTokenizer.fromTokenizerJson({
        normalizer: { type: 'Whitespace' },
        model: { type: 'WordPiece', vocab: { '[UNK]': 0 } },
      }),
    ).toThrow(/BertNormalizer/)
  })
})
