import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { Config as ConfigSchema, type SafeguardPluginConfig } from './config.js'
import { SafeguardRuntime } from './runtime.js'
import { createSafeguardApiHandler, normalizeRoutePrefix, toNodeRouteHandler } from './web.js'

export { ConfigSchema as Config }
export type { SafeguardPluginConfig }
export { SafeguardRuntime, extractTrailingUserText, extractMessageText } from './runtime.js'
export { createSafeguardApiHandler, renderDashboardHtml } from './web.js'

export const name = 'claude-safeguard'

/** Only `llm` is mandatory; `webServer` is wired lazily via ctx.inject when present. */
export const inject = ['llm']

/**
 * Wires an already-built runtime into a Cordis context. Separated from `apply`
 * so unit tests can supply mock contexts and deterministic runtimes.
 */
export function attachSafeguardPlugin(ctx: Context, runtime: SafeguardRuntime): void {
  const { config } = runtime

  runtime.onTrigger = (entry) => {
    ctx.logger.info(
      `safeguard downgrade: session=${entry.sessionId} category=${entry.apiRefusalCategory} similarity=${entry.safeguardBackendDetails.cosineSimilarity.toFixed(4)} rule=${entry.safeguardBackendDetails.matchedRuleId} model=${entry.originalModel} -> ${entry.fallbackModel}`,
    )
  }
  runtime.onWarn = (error) => {
    ctx.logger.warn(`safeguard audit log write warning: ${error instanceof Error ? error.message : String(error)}`)
  }

  ctx.on('llm/stream', (options, next) => {
    return runtime.handleStream(options, next)
  })

  if (config.webEnabled) {
    ctx.inject(['webServer'], (webCtx) => {
      const prefix = normalizeRoutePrefix(config.webRoutePrefix)
      const handler = toNodeRouteHandler(createSafeguardApiHandler(runtime, prefix))
      const disposeRoute = webCtx.webServer.register({
        kind: 'prefix',
        path: prefix,
        handler,
        auth: config.webAuth,
      })
      webCtx.logger.info(`safeguard audit dashboard available at ${prefix}`)
      webCtx.effect(() => () => {
        disposeRoute()
      })
    })
  }

  ctx.logger.info(
    `claude-safeguard active: threshold=${runtime.classifier.threshold}, fallbackModel=${config.fallbackModelName}, reasoning=${config.includeReasoning}, tokenDelayMs=${config.tokenDelayMs}ms`,
  )
}

export function apply(ctx: Context, config: SafeguardPluginConfig): void {
  const runtime = new SafeguardRuntime({ config })
  attachSafeguardPlugin(ctx, runtime)
}
