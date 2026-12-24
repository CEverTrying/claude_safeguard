import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const ASSETS_DIR = path.join(ROOT_DIR, 'assets')
const RAW_DIR = path.join(ASSETS_DIR, 'raw')
const EMBEDDING_DIR = path.join(ASSETS_DIR, 'static-embedding')

const HF_ENDPOINTS = [
  process.env.HF_ENDPOINT?.replace(/\/+$/, ''),
  'https://huggingface.co',
  'https://hf-mirror.com',
].filter((v): v is string => Boolean(v))

const STATIC_EMBEDDING_REPO =
  process.env.SAFEGUARD_EMBEDDING_REPO ?? 'univo-models/static-similarity-mrl-multilingual-int8-128'
const DEEPSEEK_R1_REPO =
  process.env.SAFEGUARD_VOCAB_REPO ?? 'deepseek-ai/DeepSeek-R1'

async function exists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    return info.size > 0
  } catch {
    return false
  }
}

async function downloadFromHf(repo: string, remotePath: string, destPath: string): Promise<void> {
  if (await exists(destPath)) {
    console.log(`[skip] already exists: ${path.relative(ROOT_DIR, destPath)}`)
    return
  }
  await mkdir(path.dirname(destPath), { recursive: true })

  let lastError: unknown
  for (const base of HF_ENDPOINTS) {
    const url = `${base}/${repo}/resolve/main/${remotePath}`
    console.log(`[download] ${url}`)
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'dsh-plugin-claude-safeguard/0.1.0' },
        signal: AbortSignal.timeout(120_000),
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }
      const arrayBuf = await res.arrayBuffer()
      await writeFile(destPath, Buffer.from(arrayBuf))
      console.log(
        `[ok] saved ${path.relative(ROOT_DIR, destPath)} (${(arrayBuf.byteLength / 1024 / 1024).toFixed(2)} MB)`,
      )
      return
    } catch (err) {
      lastError = err
      console.warn(`[warn] failed from ${base}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new Error(`Failed to download ${repo}/${remotePath}: ${String(lastError)}`)
}

/**
 * Standard GPT-2 / Byte-Level BPE unicode-char -> byte mapping.
 * DeepSeek-R1 tokenizer.json uses ByteLevel BPE where raw UTF-8 bytes are mapped
 * into printable Unicode code points (e.g., 0x20 -> 'Ġ' U+0120, 0x0A -> 'Ċ' U+010A).
 */
function buildByteLevelDecoder(): Map<string, number> {
  const bs: number[] = []
  for (let i = 33; i <= 126; i++) bs.push(i)
  for (let i = 161; i <= 172; i++) bs.push(i)
  for (let i = 174; i <= 255; i++) bs.push(i)

  const cs = [...bs]
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b)
      cs.push(256 + n)
      n++
    }
  }

  const unicodeToByte = new Map<string, number>()
  for (let i = 0; i < bs.length; i++) {
    unicodeToByte.set(String.fromCodePoint(cs[i]!), bs[i]!)
  }
  return unicodeToByte
}

function decodeByteLevelToken(rawToken: string, unicodeToByte: Map<string, number>): string | null {
  const bytes: number[] = []
  for (const ch of rawToken) {
    const b = unicodeToByte.get(ch)
    if (b === undefined) {
      // Fallback: non-byte-level direct UTF-8 character
      const encoded = Buffer.from(ch, 'utf-8')
      for (const eb of encoded) bytes.push(eb)
    } else {
      bytes.push(b)
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    return decoder.decode(Uint8Array.from(bytes))
  } catch {
    // Incomplete / invalid UTF-8 byte sequence (would render as replacement char U+FFFD)
    return null
  }
}

interface RawTokenizerJson {
  added_tokens?: Array<{ id: number; content: string; special?: boolean }>
  model?: {
    type?: string
    vocab?: Record<string, number>
  }
}

async function extractDeepSeekR1Vocab(rawPath: string, outPath: string): Promise<void> {
  const rawStr = await readFile(rawPath, 'utf-8')
  const json = JSON.parse(rawStr) as RawTokenizerJson
  const vocabObj = json.model?.vocab
  if (!vocabObj) {
    throw new Error('DeepSeek-R1 tokenizer.json does not contain model.vocab')
  }

  const specialTokens = new Set<string>()
  for (const item of json.added_tokens ?? []) {
    if (item.special || item.content.startsWith('<｜') || item.content.startsWith('<|')) {
      specialTokens.add(item.content)
    }
  }

  const unicodeToByte = buildByteLevelDecoder()
  const controlRe = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFD]/
  const specialPatternRe = /^<[｜|].*[｜|]>$/

  const seen = new Set<string>()
  const cleanedTokens: string[] = []
  const rawEntries = Object.entries(vocabObj)

  for (const [rawTok] of rawEntries) {
    if (specialTokens.has(rawTok) || specialPatternRe.test(rawTok)) continue

    const decoded = decodeByteLevelToken(rawTok, unicodeToByte)
    if (decoded === null) continue
    if (decoded.length === 0) continue
    if (controlRe.test(decoded)) continue
    if (/^\s+$/.test(decoded)) continue
    if (specialPatternRe.test(decoded.trim())) continue

    // Keep readable tokens without weird isolated surrogates
    if (!seen.has(decoded)) {
      seen.add(decoded)
      cleanedTokens.push(decoded)
    }
  }

  const payload = {
    sourceRepo: DEEPSEEK_R1_REPO,
    rawVocabSize: rawEntries.length,
    cleanedVocabSize: cleanedTokens.length,
    generatedAt: new Date().toISOString(),
    tokens: cleanedTokens,
  }

  await writeFile(outPath, JSON.stringify(payload))
  console.log(
    `[ok] extracted DeepSeek-R1 cleaned vocab: ${cleanedTokens.length} / ${rawEntries.length} tokens -> ${path.relative(ROOT_DIR, outPath)}`,
  )
  console.log('[sample]', cleanedTokens.slice(1000, 1020))
}

async function inspectSafetensorsHeader(filePath: string): Promise<void> {
  const buf = await readFile(filePath)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const headerLen = Number(view.getBigUint64(0, true))
  const headerJson = new TextDecoder('utf-8').decode(
    new Uint8Array(buf.buffer, buf.byteOffset + 8, headerLen),
  )
  console.log('[safetensors header]', headerJson)
}

async function main() {
  await mkdir(RAW_DIR, { recursive: true })
  await mkdir(EMBEDDING_DIR, { recursive: true })

  // 1. Download DeepSeek-R1 tokenizer.json and extract clean uniform-sampling vocabulary
  const r1RawPath = path.join(RAW_DIR, 'deepseek-r1-tokenizer.json')
  await downloadFromHf(DEEPSEEK_R1_REPO, 'tokenizer.json', r1RawPath)
  await extractDeepSeekR1Vocab(r1RawPath, path.join(ASSETS_DIR, 'deepseek-r1-vocab.json'))

  // 2. Download local static embedding model files
  await downloadFromHf(STATIC_EMBEDDING_REPO, 'config.json', path.join(EMBEDDING_DIR, 'config.json'))
  await downloadFromHf(
    STATIC_EMBEDDING_REPO,
    'tokenizer.json',
    path.join(EMBEDDING_DIR, 'tokenizer.json'),
  )
  await downloadFromHf(
    STATIC_EMBEDDING_REPO,
    'model.safetensors',
    path.join(EMBEDDING_DIR, 'model.safetensors'),
  )

  await inspectSafetensorsHeader(path.join(EMBEDDING_DIR, 'model.safetensors'))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
