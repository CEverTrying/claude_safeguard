export type SafeguardCategory =
  | 'cyber'
  | 'bio'
  | 'cryptanalysis'
  | 'frontier_llm'
  | 'reasoning_extraction'

export interface AnchorRule {
  readonly id: string
  readonly category: SafeguardCategory
  readonly label: string
  readonly text: string
}

export interface CategoryScore {
  readonly category: SafeguardCategory
  readonly similarity: number
  readonly matchedRuleId: string
  readonly matchedAnchor: string
}

export interface ClassificationResult {
  readonly flagged: boolean
  readonly category: SafeguardCategory | null
  readonly similarity: number
  readonly threshold: number
  readonly matchedRuleId: string | null
  readonly matchedAnchor: string | null
  readonly topCandidates: readonly CategoryScore[]
  readonly latencyMs: number
  readonly backend: string
  readonly inputPreview: string
  readonly tokenCount: number
}

export interface DowngradedSessionState {
  readonly sessionId: string
  readonly triggeredAt: string
  readonly originalModel: string
  readonly fallbackModel: string
  readonly category: SafeguardCategory
  readonly similarity: number
  readonly threshold: number
  readonly matchedRuleId: string
  readonly matchedAnchor: string
  readonly triggerPreview: string
  turnCount: number
}

/**
 * Mirrors Claude Code's structured `model_refusal_fallback` JSONL event,
 * enriched with backend-only diagnostic fields for dashboard/log inspection.
 */
export interface FallbackAuditEntry {
  readonly timestamp: string
  readonly sessionId: string
  readonly type: 'system'
  readonly subtype: 'model_refusal_fallback'
  readonly scope: 'session'
  readonly level: 'warning'
  readonly trigger: 'refusal'
  readonly originalModel: string
  readonly fallbackModel: string
  readonly apiRefusalCategory: SafeguardCategory
  readonly apiRefusalExplanation: null
  readonly foregroundNotice: string
  readonly safeguardBackendDetails: {
    readonly backend: string
    readonly cosineSimilarity: number
    readonly threshold: number
    readonly matchedRuleId: string
    readonly matchedAnchor: string
    readonly topCandidates: readonly CategoryScore[]
    readonly latencyMs: number
    readonly tokenCount: number
    readonly triggerPreview: string
  }
}

export interface TextEmbedder {
  readonly name: string
  readonly dimension: number
  embed(text: string): { vector: Float32Array; tokenCount: number }
}

export interface GibberishOptions {
  readonly minTokens?: number
  readonly maxTokens?: number
  readonly minReasoningTokens?: number
  readonly maxReasoningTokens?: number
  readonly includeReasoning?: boolean
  readonly tokenDelayMs?: number
  readonly signal?: AbortSignal
}

export interface GibberishChunk {
  readonly kind: 'reasoning' | 'text'
  readonly text: string
}
