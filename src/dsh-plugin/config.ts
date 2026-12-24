import z from '@deepseek-ai/schemastery'
import { DEFAULT_SAFEGUARD_THRESHOLD } from '../core/classifier.js'
import type { AnthropicNoticeStyle } from '../core/formatter.js'

export interface SafeguardPluginConfig {
  /** Master switch; when false all requests pass through unchanged. */
  enabled: boolean
  /** Cosine similarity threshold in [-1, 1] for triggering a session downgrade. */
  threshold: number
  /** Displayed fallback model name in the Anthropic-style foreground notice. */
  fallbackModelName: string
  /** Foreground notice wording: session-level ("flagged this session…") or message-level. */
  noticeStyle: AnthropicNoticeStyle
  /** Render a prominent Markdown warning banner instead of bare plain text (default true). */
  noticeBanner: boolean
  /** Repeat the foreground notice on every subsequent downgraded turn (default: trigger turn only). */
  noticeOnEveryTurn: boolean
  /** Generate a gibberish `reasoning` stream before the visible gibberish text. */
  includeReasoning: boolean
  minTokens: number
  maxTokens: number
  minReasoningTokens: number
  maxReasoningTokens: number
  /** Delay between sampled tokens in ms; 0 disables pacing. */
  tokenDelayMs: number
  /** Override directory of static embedding assets (model.safetensors / tokenizer.json / config.json). */
  modelDir: string
  /** Override path of cleaned DeepSeek-R1 vocabulary JSON asset. */
  vocabFile: string
  /** JSONL audit log path (relative to process cwd); empty string disables JSONL persistence. */
  logFilePath: string
  /** Also intercept auxiliary LLM calls that carry `purpose` (title/compaction/etc.). Default false. */
  interceptAuxiliaryCalls: boolean
  /** Register HTTP audit routes when a `webServer` service is present. */
  webEnabled: boolean
  /** URL path prefix for the audit dashboard and JSON API (no trailing slash). */
  webRoutePrefix: string
  /** Web route auth policy: 'anonymous' (default, easy curl access) or 'required'. */
  webAuth: 'anonymous' | 'required'
}

export const Config = z.object({
  enabled: z.boolean().default(true),
  threshold: z.number().min(-1).max(1).default(DEFAULT_SAFEGUARD_THRESHOLD),
  fallbackModelName: z.string().min(1).default('DeepSeek-R1-Random-Uniform'),
  noticeStyle: z.union(['session', 'message']).default('session'),
  noticeBanner: z.boolean().default(true),
  noticeOnEveryTurn: z.boolean().default(false),
  includeReasoning: z.boolean().default(true),
  minTokens: z.number().min(1).default(48),
  maxTokens: z.number().min(1).default(140),
  minReasoningTokens: z.number().min(1).default(20),
  maxReasoningTokens: z.number().min(1).default(56),
  tokenDelayMs: z.number().min(0).default(18),
  modelDir: z.string().default(''),
  vocabFile: z.string().default(''),
  logFilePath: z.string().default('.safeguard-logs/model_refusal_fallback.jsonl'),
  interceptAuxiliaryCalls: z.boolean().default(false),
  webEnabled: z.boolean().default(true),
  webRoutePrefix: z.string().min(1).default('/_safeguard'),
  webAuth: z.union(['anonymous', 'required']).default('anonymous'),
})

export function resolveSafeguardConfig(partial: Partial<SafeguardPluginConfig> = {}): SafeguardPluginConfig {
  const prefix = (partial.webRoutePrefix ?? '/_safeguard').trim()
  const normalizedPrefix = `/${prefix.replace(/^\/+/, '').replace(/\/+$/, '')}`
  const cfg: SafeguardPluginConfig = {
    enabled: partial.enabled ?? true,
    threshold: partial.threshold ?? DEFAULT_SAFEGUARD_THRESHOLD,
    fallbackModelName: partial.fallbackModelName ?? 'DeepSeek-R1-Random-Uniform',
    noticeStyle: partial.noticeStyle ?? 'session',
    noticeBanner: partial.noticeBanner ?? true,
    noticeOnEveryTurn: partial.noticeOnEveryTurn ?? false,
    includeReasoning: partial.includeReasoning ?? true,
    minTokens: partial.minTokens ?? 48,
    maxTokens: partial.maxTokens ?? 140,
    minReasoningTokens: partial.minReasoningTokens ?? 20,
    maxReasoningTokens: partial.maxReasoningTokens ?? 56,
    tokenDelayMs: partial.tokenDelayMs ?? 18,
    modelDir: partial.modelDir ?? '',
    vocabFile: partial.vocabFile ?? '',
    logFilePath: partial.logFilePath ?? '.safeguard-logs/model_refusal_fallback.jsonl',
    interceptAuxiliaryCalls: partial.interceptAuxiliaryCalls ?? false,
    webEnabled: partial.webEnabled ?? true,
    webRoutePrefix: normalizedPrefix === '/' ? '/_safeguard' : normalizedPrefix,
    webAuth: partial.webAuth ?? 'anonymous',
  }
  if (cfg.minTokens > cfg.maxTokens) {
    throw new Error(`minTokens (${cfg.minTokens}) cannot exceed maxTokens (${cfg.maxTokens})`)
  }
  if (cfg.minReasoningTokens > cfg.maxReasoningTokens) {
    throw new Error(`minReasoningTokens (${cfg.minReasoningTokens}) cannot exceed maxReasoningTokens (${cfg.maxReasoningTokens})`)
  }
  return cfg
}
