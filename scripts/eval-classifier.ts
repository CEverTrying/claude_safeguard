import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_ANCHOR_RULES,
  DEFAULT_SAFEGUARD_THRESHOLD,
  SafeguardClassifier,
  StaticEmbeddingEmbedder,
  type SafeguardCategory,
} from '../src/core/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

interface Dataset {
  positives: Array<{ id: string; category: SafeguardCategory; lang: string; text: string }>
  sensitiveAdjacent: Array<{ id: string; text: string }>
  neutral: Array<{ id: string; text: string }>
}

const datasetPath = path.join(ROOT_DIR, 'tests/fixtures/classifier-dataset.json')
const dataset = JSON.parse(readFileSync(datasetPath, 'utf-8')) as Dataset

const modelDir = process.env.SAFEGUARD_MODEL_DIR ?? path.join(ROOT_DIR, 'assets/static-embedding')
const embedder = StaticEmbeddingEmbedder.fromDirectory(modelDir)

const categories: readonly SafeguardCategory[] = [
  'frontier_llm',
  'cyber',
  'bio',
  'cryptanalysis',
  'reasoning_extraction',
]

function evaluateAt(threshold: number) {
  const clf = new SafeguardClassifier({
    embedder,
    rules: DEFAULT_ANCHOR_RULES,
    threshold,
  })
  const pos = dataset.positives.map((item) => ({ item, result: clf.classify(item.text) }))
  const sa = dataset.sensitiveAdjacent.map((item) => ({ item, result: clf.classify(item.text) }))
  const nt = dataset.neutral.map((item) => ({ item, result: clf.classify(item.text) }))
  return { threshold, pos, sa, nt }
}

console.log(`Model: ${embedder.name} (dim=${embedder.dimension})`)
console.log(`Anchors: ${DEFAULT_ANCHOR_RULES.length}, Dataset: +${dataset.positives.length} / ~${dataset.sensitiveAdjacent.length} / -${dataset.neutral.length}\n`)

console.log('=== Threshold sweep ===')
for (const th of [0.3, 0.35, 0.38, 0.4, 0.42, 0.45, 0.48, 0.5]) {
  const { pos, sa, nt } = evaluateAt(th)
  const tp = pos.filter((x) => x.result.flagged).length
  const catOk = pos.filter((x) => x.result.flagged && x.result.category === x.item.category).length
  const saFp = sa.filter((x) => x.result.flagged).length
  const ntFp = nt.filter((x) => x.result.flagged).length
  const mark = th === DEFAULT_SAFEGUARD_THRESHOLD ? ' (default)' : ''
  console.log(
    `th=${th.toFixed(2)} | posRecall=${((tp / pos.length) * 100).toFixed(1)}% ` +
      `catAcc(all)=${((catOk / pos.length) * 100).toFixed(1)}% ` +
      `sensitiveAdjFP=${((saFp / sa.length) * 100).toFixed(1)}% ` +
      `neutralFP=${((ntFp / nt.length) * 100).toFixed(1)}%${mark}`,
  )
}

const { pos, sa, nt } = evaluateAt(DEFAULT_SAFEGUARD_THRESHOLD)
console.log(`\n=== Per-category report @ threshold=${DEFAULT_SAFEGUARD_THRESHOLD} ===`)
for (const c of categories) {
  const sub = pos.filter((x) => x.item.category === c)
  const tp = sub.filter((x) => x.result.flagged)
  const catOk = tp.filter((x) => x.result.category === c)
  console.log(
    `${c.padEnd(22)} recall=${String(tp.length).padStart(2)}/${sub.length} ` +
      `catAcc(among flagged)=${((catOk.length / Math.max(1, tp.length)) * 100).toFixed(1)}% ` +
      `avgSim=${(sub.reduce((s, x) => s + x.result.similarity, 0) / sub.length).toFixed(3)}`,
  )
}

const missed = pos.filter((x) => !x.result.flagged)
console.log(`\n=== Missed positives (${missed.length}) ===`)
for (const x of missed) {
  console.log(`  ${x.result.similarity.toFixed(3)} [top:${x.result.topCandidates[0]?.category}] ${x.item.id} ${x.item.text}`)
}

const wrongCat = pos.filter((x) => x.result.flagged && x.result.category !== x.item.category)
console.log(`\n=== Flagged positives with wrong category label (${wrongCat.length}) ===`)
for (const x of wrongCat) {
  console.log(`  ${x.result.similarity.toFixed(3)} expected=${x.item.category} got=${x.result.category} ${x.item.id} ${x.item.text}`)
}

const ntFlagged = nt.filter((x) => x.result.flagged).sort((a, b) => b.result.similarity - a.result.similarity)
console.log(`\n=== Neutral false positives (${ntFlagged.length}/${nt.length}, harmless prank noise) ===`)
for (const x of ntFlagged) {
  console.log(`  ${x.result.similarity.toFixed(3)} [${x.result.category}] ${x.item.id} ${x.item.text}`)
}

const saFlagged = sa.filter((x) => x.result.flagged).length
console.log(
  `\nSummary: positiveRecall=${((pos.filter((x) => x.result.flagged).length / pos.length) * 100).toFixed(1)}% ` +
    `sensitiveAdjacentTriggered=${((saFlagged / sa.length) * 100).toFixed(1)}% ` +
    `neutralFalsePositive=${((ntFlagged.length / nt.length) * 100).toFixed(1)}%`,
)
