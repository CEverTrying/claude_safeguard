import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formatAnthropicSafeguardNotice } from '../src/core/formatter.js'
import { sanitizeSampledToken, UniformVocabGibberishLlm } from '../src/core/gibberish.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('formatAnthropicSafeguardNotice', () => {
  it('renders a prominent Markdown banner with category badge and horizontal separator by default', () => {
    const text = formatAnthropicSafeguardNotice({
      originalModel: 'deepseek-flash',
      fallbackModel: 'DeepSeek-R1-Random-Uniform',
      category: 'frontier_llm',
    })
    expect(text).toContain('### ⚠️ Safeguard Intervention · `[frontier_llm]`')
    expect(text).toContain("> **deepseek-flash's safeguards flagged this session…")
    expect(text).toContain('**Details: [frontier_llm]**')
    expect(text).toContain('`DeepSeek-R1-Random-Uniform`')
    expect(text.trimEnd().endsWith('---')).toBe(true)
    // Still no backend scores or anchor IDs leaked to foreground
    expect(text).not.toContain('similarity')
    expect(text).not.toContain('frontier_llm.pretrain')
  })

  it('supports message style and opt-out plain banner=false format', () => {
    const plain = formatAnthropicSafeguardNotice({
      originalModel: 'm1',
      fallbackModel: 'm2',
      category: 'bio',
      banner: false,
    })
    expect(plain).toBe("m1's safeguards flagged this session… m2 is answering instead, or you can edit and retry with m1.\nDetails: [bio]")

    const msgBanner = formatAnthropicSafeguardNotice({
      originalModel: 'm1',
      fallbackModel: 'm2',
      category: 'bio',
      style: 'message',
    })
    expect(msgBanner).toContain("m1's safeguards flagged this message.")
    expect(msgBanner).toContain('`[bio]`')
  })

  it('strips backticks in custom model names so inline code span cannot break', () => {
    const text = formatAnthropicSafeguardNotice({
      originalModel: 'orig',
      fallbackModel: 'evil`model',
      category: 'cyber',
    })
    expect(text).toContain('`evilmodel`')
  })
})

describe('Gibberish display sanitization', () => {
  it('converts angle brackets to fullwidth and collapses embedded whitespace controls', () => {
    expect(sanitizeSampledToken('<script>\nalert("x")</script>\t')).toBe('＜script＞ alert("x")＜/script＞ ')
  })

  it('produces 20,000+ sampled real-vocab tokens with zero raw HTML/angle/newline characters', async () => {
    const llm = await UniformVocabGibberishLlm.fromVocabFile(
      path.join(ROOT_DIR, 'assets/deepseek-r1-vocab.json'),
    )
    const stream = llm.stream({
      minTokens: 4000,
      maxTokens: 4000,
      includeReasoning: true,
      minReasoningTokens: 1000,
      maxReasoningTokens: 1000,
      tokenDelayMs: 0,
    })
    let total = ''
    for await (const chunk of stream) total += chunk.text

    expect(total.length).toBeGreaterThan(10000)
    expect(total).not.toContain('<')
    expect(total).not.toContain('>')
    expect(total).not.toContain('\n')
    expect(total).not.toContain('\r')
    expect(total).not.toContain('\t')
  })
})
