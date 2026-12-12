import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type FirstBatchFileEntry = {
  year: number
  month: number
  set: number
  sha256: string
}

type FirstBatchManifest = {
  files?: FirstBatchFileEntry[]
}

export type VerifiedSampleLookup = ReadonlyMap<string, string>

let cachedLookup: VerifiedSampleLookup | null = null

/**
 * 加载首批 21 份已验证六级真题的 SHA-256 清单，用于区分「已验证样本」与「仅结构兼容」。
 * 开发态读仓库 docs/first-batch-pdfs.json，构建/打包后读主进程产物旁的 corpus/first-batch-pdfs.json。
 */
export function loadVerifiedSampleLookup(manifestPath?: string): VerifiedSampleLookup {
  if (!manifestPath && cachedLookup !== null) {
    return cachedLookup
  }

  const candidates = manifestPath
    ? [manifestPath]
    : [
        join(__dirname, 'corpus', 'first-batch-pdfs.json'),
        join(__dirname, '..', 'corpus', 'first-batch-pdfs.json'),
        join(process.cwd(), 'docs', 'first-batch-pdfs.json')
      ]

  const map = new Map<string, string>()
  for (const candidate of candidates) {
    try {
      const raw = readFileSync(candidate, 'utf8')
      const parsed = JSON.parse(raw) as FirstBatchManifest
      if (Array.isArray(parsed.files)) {
        for (const item of parsed.files) {
          if (typeof item.sha256 === 'string' && item.sha256.length === 64) {
            const month = String(item.month).padStart(2, '0')
            map.set(item.sha256.toLowerCase(), `cet6-${item.year}-${month}-s${item.set}`)
          }
        }
        break
      }
    } catch {
      // 尝试下一个候选路径
    }
  }

  if (!manifestPath) {
    cachedLookup = map
  }
  return map
}
