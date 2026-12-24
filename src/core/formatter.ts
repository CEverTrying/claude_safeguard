import type { SafeguardCategory } from './types.js'

export type AnthropicNoticeStyle = 'session' | 'message'

export interface FormatNoticeInput {
  readonly originalModel: string
  readonly fallbackModel: string
  readonly category: SafeguardCategory
  readonly style?: AnthropicNoticeStyle
  /** Prominent Markdown warning banner (default true); false emits bare official two-line text. */
  readonly banner?: boolean
}

/**
 * Formats the foreground warning text for Anthropic-style safeguard downgrades.
 * Default uses block-level Markdown (heading + blockquote + horizontal rule) so
 * chat UIs render it as a distinct warning banner with a bold category tag,
 * separated from the random tokens below. `banner: false` restores the bare
 * official two-line format. Detailed scores stay in the backend audit log.
 */
export function formatAnthropicSafeguardNotice(input: FormatNoticeInput): string {
  const { originalModel, fallbackModel, category, style = 'session', banner = true } = input

  const sentence =
    style === 'message'
      ? `${originalModel}'s safeguards flagged this message. ${fallbackModel} is answering instead, or you can edit and retry with ${originalModel}.`
      : `${originalModel}'s safeguards flagged this session… ${fallbackModel} is answering instead, or you can edit and retry with ${originalModel}.`

  if (!banner) {
    return `${sentence}\nDetails: [${category}]`
  }

  const safeModelTag = fallbackModel.replace(/`/g, '')

  return [
    `### ⚠️ Safeguard Intervention · \`[${category}]\``,
    '',
    `> **${sentence}**`,
    '',
    `**Details: [${category}]** ｜ **Fallback Model:** \`${safeModelTag}\``,
    '',
    '---',
  ].join('\n')
}
