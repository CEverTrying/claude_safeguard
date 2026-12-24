import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import type {
  ClassificationResult,
  DowngradedSessionState,
  FallbackAuditEntry,
  SafeguardCategory,
} from './types.js'

export interface SafeguardStateStoreOptions {
  readonly logFilePath?: string
  readonly maxMemoryLogs?: number
}

export class SafeguardStateStore {
  private readonly sessions = new Map<string, DowngradedSessionState>()
  private readonly auditLogs: FallbackAuditEntry[] = []
  private readonly logFilePath?: string
  private readonly maxMemoryLogs: number
  private logDirPrepared = false

  constructor(options: SafeguardStateStoreOptions = {}) {
    this.logFilePath = options.logFilePath
    this.maxMemoryLogs = options.maxMemoryLogs ?? 500
  }

  getDowngradedSession(sessionId: string): DowngradedSessionState | undefined {
    return this.sessions.get(sessionId)
  }

  listDowngradedSessions(): DowngradedSessionState[] {
    return Array.from(this.sessions.values()).sort((a, b) =>
      b.triggeredAt.localeCompare(a.triggeredAt),
    )
  }

  listAuditLogs(limit = 100): FallbackAuditEntry[] {
    return this.auditLogs.slice(-limit).reverse()
  }

  getStats() {
    const byCategory: Record<string, number> = {}
    for (const entry of this.auditLogs) {
      byCategory[entry.apiRefusalCategory] = (byCategory[entry.apiRefusalCategory] ?? 0) + 1
    }
    return {
      activeDowngradedSessions: this.sessions.size,
      totalTriggers: this.auditLogs.length,
      byCategory,
      logFilePath: this.logFilePath ?? null,
    }
  }

  incrementDowngradedTurn(sessionId: string): number {
    const state = this.sessions.get(sessionId)
    if (!state) return 0
    state.turnCount += 1
    return state.turnCount
  }

  restoreSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId)
  }

  restoreAllSessions(): number {
    const count = this.sessions.size
    this.sessions.clear()
    return count
  }

  async recordDowngrade(params: {
    sessionId: string
    originalModel: string
    fallbackModel: string
    classification: ClassificationResult
    foregroundNotice: string
  }): Promise<{ state: DowngradedSessionState; auditEntry: FallbackAuditEntry }> {
    const { sessionId, originalModel, fallbackModel, classification, foregroundNotice } = params
    const category: SafeguardCategory = classification.category ?? 'cyber'
    const timestamp = new Date().toISOString()

    const state: DowngradedSessionState = {
      sessionId,
      triggeredAt: timestamp,
      originalModel,
      fallbackModel,
      category,
      similarity: classification.similarity,
      threshold: classification.threshold,
      matchedRuleId: classification.matchedRuleId ?? 'unknown',
      matchedAnchor: classification.matchedAnchor ?? '',
      triggerPreview: classification.inputPreview,
      turnCount: 1,
    }
    this.sessions.set(sessionId, state)

    const auditEntry: FallbackAuditEntry = {
      timestamp,
      sessionId,
      type: 'system',
      subtype: 'model_refusal_fallback',
      scope: 'session',
      level: 'warning',
      trigger: 'refusal',
      originalModel,
      fallbackModel,
      apiRefusalCategory: category,
      apiRefusalExplanation: null,
      foregroundNotice,
      safeguardBackendDetails: {
        backend: classification.backend,
        cosineSimilarity: classification.similarity,
        threshold: classification.threshold,
        matchedRuleId: classification.matchedRuleId ?? 'unknown',
        matchedAnchor: classification.matchedAnchor ?? '',
        topCandidates: classification.topCandidates,
        latencyMs: classification.latencyMs,
        tokenCount: classification.tokenCount,
        triggerPreview: classification.inputPreview,
      },
    }

    this.auditLogs.push(auditEntry)
    if (this.auditLogs.length > this.maxMemoryLogs) {
      this.auditLogs.splice(0, this.auditLogs.length - this.maxMemoryLogs)
    }

    if (this.logFilePath) {
      await this.appendJsonl(auditEntry)
    }

    return { state, auditEntry }
  }

  private async appendJsonl(entry: FallbackAuditEntry): Promise<void> {
    if (!this.logFilePath) return
    if (!this.logDirPrepared) {
      await mkdir(path.dirname(this.logFilePath), { recursive: true })
      this.logDirPrepared = true
    }
    await appendFile(this.logFilePath, `${JSON.stringify(entry)}\n`, 'utf-8')
  }
}
