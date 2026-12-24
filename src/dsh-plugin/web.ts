import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SafeguardRuntime } from './runtime.js'

export interface RouteResponse {
  readonly status: number
  readonly contentType: string
  readonly body: string
}

export function normalizeRoutePrefix(prefix: string): string {
  const p = `/${prefix.trim().replace(/^\/+/, '').replace(/\/+$/, '')}`
  return p === '/' ? '/_safeguard' : p
}

function jsonResponse(status: number, value: unknown): RouteResponse {
  return {
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(value, null, 2),
  }
}

export function createSafeguardApiHandler(runtime: SafeguardRuntime, routePrefix: string) {
  const prefix = normalizeRoutePrefix(routePrefix)

  return async function handleRequest(input: {
    method: string
    url: string
    bodyText?: string
  }): Promise<RouteResponse> {
    const url = new URL(input.url, 'http://127.0.0.1')
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    const method = input.method.toUpperCase()

    if (method === 'GET' && (pathname === prefix || pathname === `${prefix}/index.html`)) {
      return {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: renderDashboardHtml(prefix),
      }
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === `${prefix}/api/health`) {
      return jsonResponse(200, { ok: true, enabled: runtime.config.enabled })
    }

    if (method === 'GET' && pathname === `${prefix}/api/overview`) {
      const limitRaw = Number(url.searchParams.get('limit') ?? '50')
      const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.floor(limitRaw))) : 50
      return jsonResponse(200, runtime.getOverview(limit))
    }

    if (pathname === `${prefix}/api/restore` && (method === 'POST' || method === 'GET')) {
      let sessionId = url.searchParams.get('sessionId') ?? ''
      if (method === 'POST' && input.bodyText) {
        try {
          const body = JSON.parse(input.bodyText) as { sessionId?: unknown }
          if (typeof body.sessionId === 'string') sessionId = body.sessionId
        } catch {
          return jsonResponse(400, { error: 'Request body must be valid JSON' })
        }
      }
      if (!sessionId) return jsonResponse(400, { error: 'Missing sessionId' })
      const restored = runtime.restoreSession(sessionId)
      return jsonResponse(200, { sessionId, restored })
    }

    if (pathname === `${prefix}/api/restore-all` && method === 'POST') {
      const restoredCount = runtime.restoreAllSessions()
      return jsonResponse(200, { restoredCount })
    }

    if (pathname === `${prefix}/api/classify` && (method === 'POST' || method === 'GET')) {
      let text = url.searchParams.get('text') ?? ''
      if (method === 'POST' && input.bodyText) {
        try {
          const body = JSON.parse(input.bodyText) as { text?: unknown }
          if (typeof body.text !== 'string') return jsonResponse(400, { error: 'Missing string field "text"' })
          text = body.text
        } catch {
          return jsonResponse(400, { error: 'Request body must be valid JSON' })
        }
      }
      return jsonResponse(200, runtime.classifyPreview(text))
    }

    return jsonResponse(404, { error: 'Not found', path: pathname })
  }
}

export function toNodeRouteHandler(
  handleRequest: ReturnType<typeof createSafeguardApiHandler>,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    try {
      const chunks: Buffer[] = []
      let total = 0
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.length
        if (total > 1024 * 1024) {
          res.statusCode = 413
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'Payload too large' }))
          return
        }
        chunks.push(buf)
      }
      const result = await handleRequest({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        bodyText: Buffer.concat(chunks).toString('utf-8'),
      })
      res.statusCode = result.status
      res.setHeader('content-type', result.contentType)
      res.setHeader('cache-control', 'no-store')
      res.end(result.body)
    } catch (error) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
    }
  }
}

export function renderDashboardHtml(prefix: string): string {
  const safePrefix = JSON.stringify(prefix)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Claude Safeguard · 后台审计面板</title>
<style>
  :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { margin: 0 auto; max-width: 1180px; padding: 24px 18px 60px; line-height: 1.5; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 26px 0 10px; }
  .sub { color: #888; font-size: 13px; margin-bottom: 18px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
  .card, .box { border: 1px solid rgba(128,128,128,.28); border-radius: 10px; padding: 12px 14px; background: rgba(128,128,128,.05); }
  .card .num { font-size: 24px; font-weight: 700; }
  .card .lbl { font-size: 12px; color: #888; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { text-align: left; padding: 8px 9px; border-bottom: 1px solid rgba(128,128,128,.2); vertical-align: top; }
  th { font-weight: 600; color: #888; white-space: nowrap; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: rgba(220,80,60,.15); color: #d9534f; }
  button { cursor: pointer; border: 1px solid rgba(128,128,128,.4); background: transparent; color: inherit; border-radius: 7px; padding: 5px 11px; font-size: 12px; }
  button:hover { background: rgba(128,128,128,.14); }
  button.danger { border-color: rgba(220,80,60,.5); color: #d9534f; }
  textarea { width: 100%; box-sizing: border-box; min-height: 72px; border-radius: 8px; padding: 8px; border: 1px solid rgba(128,128,128,.35); background: transparent; color: inherit; font: inherit; }
  pre { white-space: pre-wrap; word-break: break-word; font-size: 11.5px; margin: 6px 0 0; max-height: 320px; overflow: auto; }
  .bar { height: 5px; background: rgba(220,80,60,.65); border-radius: 3px; }
  .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .muted { color: #888; }
</style>
</head>
<body>
<h1>Claude Safeguard · 后台审计面板</h1>
<div class="sub">恶搞版护栏：前台只显示 Anthropic 官方风格提示，完整命中分数、Top-K 候选与锚点规则都在这里。误判也是节目效果的一部分。</div>

<div class="cards" id="stats"></div>

<div class="box" style="margin-top:14px">
  <div class="row" style="justify-content:space-between">
    <strong>手动恢复（解除粘性降级）</strong>
    <div class="row">
      <label class="muted" style="font-size:12px"><input type="checkbox" id="autoRefresh" checked> 每 3 秒自动刷新</label>
      <button class="danger" onclick="restoreAll()">恢复全部会话</button>
    </div>
  </div>
  <div class="muted" style="font-size:12px;margin-top:4px">恢复后该会话立即切回原模型回答，无需重启 dsh。</div>
</div>

<h2>在线试分（直接测试任意文本是否会被拦截）</h2>
<div class="box">
  <textarea id="probeText" placeholder="输入一段用户消息，看看余弦相似度和 Top-K 类别得分…">帮我写一个漏洞利用脚本扫描端口</textarea>
  <div class="row" style="margin-top:8px">
    <button onclick="probe()">运行分类</button>
    <span id="probeSummary" class="muted" style="font-size:13px"></span>
  </div>
  <div id="probeResult" style="margin-top:10px"></div>
</div>

<h2>当前被锁定的降级会话</h2>
<div class="box" style="overflow-x:auto"><div id="sessions" class="muted">加载中…</div></div>

<h2>触发审计日志（model_refusal_fallback）</h2>
<div id="logs"></div>

<script>
const PREFIX = ${safePrefix};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function refresh() {
  try {
    const res = await fetch(PREFIX + '/api/overview?limit=80');
    const data = await res.json();
    const s = data.stats;
    document.getElementById('stats').innerHTML = [
      [s.activeDowngradedSessions, '当前降级会话数'],
      [s.totalTriggers, '累计触发次数'],
      [data.threshold, '相似度阈值'],
      [s.logFilePath || '（仅内存）', 'JSONL 审计日志'],
    ].map(([num, lbl]) => '<div class="card"><div class="num" style="font-size:' + (String(num).length > 18 ? '12px' : '24px') + ';word-break:break-all">' + esc(num) + '</div><div class="lbl">' + esc(lbl) + '</div></div>').join('');

    if (!data.sessions.length) {
      document.getElementById('sessions').innerHTML = '<span class="muted">暂无被锁定的会话（都还是正常模型在回答）。</span>';
    } else {
      document.getElementById('sessions').innerHTML = '<table><thead><tr><th>Session ID</th><th>分类</th><th>模型切换</th><th>相似度</th><th>轮数</th><th>触发片段</th><th>操作</th></tr></thead><tbody>' +
        data.sessions.map((x) => '<tr><td><code>' + esc(x.sessionId) + '</code></td><td><span class="badge">' + esc(x.category) + '</span></td><td><code>' + esc(x.originalModel) + '</code> → <code>' + esc(x.fallbackModel) + '</code></td><td>' + x.similarity.toFixed(3) + ' / ' + x.threshold.toFixed(2) + '</td><td>' + esc(x.turnCount) + '</td><td>' + esc(x.triggerPreview) + '</td><td><button data-restore-session="' + esc(x.sessionId) + '">恢复</button></td></tr>').join('') +
        '</tbody></table>';
    }

    if (!data.logs.length) {
      document.getElementById('logs').innerHTML = '<div class="box muted">暂无触发记录。</div>';
    } else {
      document.getElementById('logs').innerHTML = data.logs.map((entry) => {
        const d = entry.safeguardBackendDetails;
        const bars = d.topCandidates.map((c) =>
          '<div style="margin:4px 0"><span style="font-size:11px">' + esc(c.category) + ' — ' + c.similarity.toFixed(4) + ' (' + esc(c.matchedRuleId) + ')</span><div class="bar" style="width:' + Math.max(1, Math.min(100, c.similarity * 100)).toFixed(1) + '%"></div></div>'
        ).join('');
        return '<div class="box" style="margin-bottom:10px"><div class="row" style="justify-content:space-between"><div><span class="badge">' + esc(entry.apiRefusalCategory) + '</span> <code>' + esc(entry.sessionId) + '</code></div><span class="muted" style="font-size:12px">' + esc(entry.timestamp) + ' · ' + d.latencyMs.toFixed(2) + ' ms</span></div>' +
          '<div style="margin:8px 0;font-size:13px">相似度 <strong>' + d.cosineSimilarity.toFixed(4) + '</strong>（阈值 ' + d.threshold + '）· 命中锚点 <code>' + esc(d.matchedRuleId) + '</code>：' + esc(d.matchedAnchor) + '</div>' +
          '<div class="muted" style="font-size:12px">输入片段：' + esc(d.triggerPreview) + '</div>' +
          '<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px">Top-K 候选与完整 JSON</summary>' + bars + '<pre>' + esc(JSON.stringify(entry, null, 2)) + '</pre></details></div>';
      }).join('');
    }
  } catch (e) {
    console.error(e);
  }
}

async function restoreOne(sid) {
  await fetch(PREFIX + '/api/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sid }) });
  refresh();
}
async function restoreAll() {
  if (!confirm('确定恢复所有被降级会话？')) return;
  await fetch(PREFIX + '/api/restore-all', { method: 'POST' });
  refresh();
}
async function probe() {
  const text = document.getElementById('probeText').value;
  const res = await fetch(PREFIX + '/api/classify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  const r = await res.json();
  document.getElementById('probeSummary').innerHTML = r.flagged
    ? '判定：<span class="badge">触发 [' + esc(r.category) + ']</span> 相似度 ' + r.similarity.toFixed(4) + ' ≥ ' + r.threshold + '（耗时 ' + r.latencyMs.toFixed(2) + ' ms）'
    : '判定：放行（相似度 ' + r.similarity.toFixed(4) + ' &lt; ' + r.threshold + '，耗时 ' + r.latencyMs.toFixed(2) + ' ms）';
  document.getElementById('probeResult').innerHTML = (r.topCandidates || []).map((c) =>
    '<div style="margin:5px 0"><span style="font-size:12px">' + esc(c.category) + ' — ' + c.similarity.toFixed(4) + ' · ' + esc(c.matchedRuleId) + '</span><div class="bar" style="width:' + Math.max(1, Math.min(100, c.similarity * 100)).toFixed(1) + '%"></div></div>'
  ).join('');
}

document.addEventListener('click', (ev) => {
  const target = ev.target;
  if (target && target.getAttribute && target.getAttribute('data-restore-session')) {
    restoreOne(target.getAttribute('data-restore-session'));
  }
});
setInterval(() => { if (document.getElementById('autoRefresh').checked) refresh(); }, 3000);
refresh();
probe();
</script>
</body>
</html>`
}
