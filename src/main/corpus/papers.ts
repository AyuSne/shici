import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ImportFailure } from '../../shared/library'
import type { AppDatabase } from '../db/database'
import type {
  BundledPaper,
  BundledPaperManifest,
  BundledPaperManifestEntry
} from './paper-builder'
import { CorpusError, reasonOf } from './source'

function readJsonFile(path: string, what: string): unknown {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new CorpusError(`${what}读不出来`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new CorpusError(`${what}不是合法 JSON`)
  }
}

export function readBundledPaperManifest(directory: string): BundledPaperManifest | null {
  const manifestPath = join(directory, 'papers', 'manifest.json')
  if (!existsSync(manifestPath)) {
    return null
  }
  const raw = readJsonFile(manifestPath, '整卷清单')
  if (
    typeof raw !== 'object' ||
    raw === null ||
    (raw as Record<string, unknown>).schema !== 1 ||
    !Array.isArray((raw as Record<string, unknown>).papers)
  ) {
    throw new CorpusError('整卷清单格式不合法')
  }
  return raw as BundledPaperManifest
}

export function readBundledPaper(
  directory: string,
  entry: BundledPaperManifestEntry
): BundledPaper {
  if (entry.file !== basename(entry.file) || !entry.file.endsWith('.json')) {
    throw new CorpusError(`${entry.id} 的文件名不是目录内的 .json 文件`)
  }
  const paperPath = join(directory, 'papers', entry.file)
  const raw = readJsonFile(paperPath, `整卷 ${entry.id}`)
  if (
    typeof raw !== 'object' ||
    raw === null ||
    (raw as Record<string, unknown>).schema !== 1 ||
    (raw as Record<string, unknown>).id !== entry.id ||
    !Array.isArray((raw as Record<string, unknown>).units)
  ) {
    throw new CorpusError(`整卷 ${entry.id} 结构不合法`)
  }
  return raw as BundledPaper
}

type ExistingUnitRow = {
  id: string
  ordinal: number
  part_label: string | null
  label: string
  status: string
  content_sha256: string | null
  manual_override: number
}

/**
 * 把随包核验过的整卷结构幂等补入本机库：
 * - 不碰 article/paragraph/sentence/annotation 正文与已收集原句；
 * - 已被用户删除的随包文章绝不复活、不重建其单元；
 * - manual_override = 1 的人工修正单元绝不覆盖；
 * - 重复执行与重启完全幂等，不产生重复卷或重复单元。
 */
export function importBundledPapers(
  database: AppDatabase,
  directory: string,
  deletedArticleIds: ReadonlySet<string>
): { failed: ImportFailure[] } {
  let manifest: BundledPaperManifest | null
  try {
    manifest = readBundledPaperManifest(directory)
  } catch (error) {
    return { failed: [{ id: 'papers-manifest', reason: reasonOf(error) }] }
  }
  if (!manifest) {
    return { failed: [] }
  }

  const failed: ImportFailure[] = []

  const upsertPaper = database.prepare(
    `INSERT INTO exam_paper (
       id, exam_type, exam_label, session_key, session_label,
       exam_year, exam_month, exam_set, set_label, title,
       source_pdf, source_sha256, page_count, content_sha256
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       exam_type = excluded.exam_type,
       exam_label = excluded.exam_label,
       session_key = excluded.session_key,
       session_label = excluded.session_label,
       exam_year = excluded.exam_year,
       exam_month = excluded.exam_month,
       exam_set = excluded.exam_set,
       set_label = excluded.set_label,
       source_pdf = excluded.source_pdf,
       source_sha256 = excluded.source_sha256,
       page_count = excluded.page_count,
       content_sha256 = excluded.content_sha256`
  )

  const selectUnit = database.prepare(
    `SELECT id, ordinal, part_label, label, status, content_sha256, manual_override
       FROM paper_unit
      WHERE id = ?`
  )

  const articleExists = database.prepare('SELECT 1 FROM article WHERE id = ?')

  const insertUnit = database.prepare(
    `INSERT INTO paper_unit (
       id, paper_id, unit_kind, part_label, label, status, ordinal,
       article_id, page_start, page_end, region_json, content_json, content_sha256
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )

  const updateUnit = database.prepare(
    `UPDATE paper_unit
        SET paper_id = ?, unit_kind = ?, part_label = ?, label = ?, status = ?,
            ordinal = ?, article_id = ?, page_start = ?, page_end = ?,
            region_json = ?, content_json = ?, content_sha256 = ?
      WHERE id = ?`
  )

  for (const entry of manifest.papers) {
    let paper: BundledPaper
    try {
      paper = readBundledPaper(directory, entry)
    } catch (error) {
      failed.push({ id: entry.id, reason: reasonOf(error) })
      continue
    }

    try {
      database.transaction(() => {
        // 如果该卷下所有关联文章都被用户主动删光，则不再把整卷复活出来（除非已有其他非文章单元？
        // 若用户把一篇删掉，其余单元与未删文章正常保留）。
        const articleUnits = paper.units.filter((u) => u.articleId !== null)
        const allArticlesDeleted =
          articleUnits.length > 0 &&
          articleUnits.every((u) => deletedArticleIds.has(u.articleId!))
        if (allArticlesDeleted) {
          return
        }

        upsertPaper.run(
          paper.id,
          paper.examType,
          paper.examLabel,
          paper.sessionKey,
          paper.sessionLabel,
          paper.examYear,
          paper.examMonth,
          paper.examSet,
          paper.setLabel,
          paper.title,
          paper.source.pdf,
          paper.source.sha256,
          paper.source.pages,
          paper.contentSha256
        )

        for (const unit of paper.units) {
          if (unit.articleId !== null) {
            // 已被用户主动删除的文章绝不复活，也不恢复指向它的 paper_unit。
            if (deletedArticleIds.has(unit.articleId)) {
              continue
            }
            if (articleExists.get(unit.articleId) === undefined) {
              continue
            }
          }

          const existing = selectUnit.get(unit.id) as ExistingUnitRow | undefined
          if (existing?.manual_override === 1) {
            // 保留人工修正，绝不覆盖。
            continue
          }

          if (
            existing &&
            existing.content_sha256 === unit.contentSha256 &&
            existing.ordinal === unit.ordinal &&
            existing.part_label === unit.partLabel &&
            existing.status === unit.status &&
            existing.label === unit.label
          ) {
            continue
          }

          const regionJson = JSON.stringify(unit.region)
          const contentJson = JSON.stringify(unit.content)

          if (existing) {
            updateUnit.run(
              paper.id,
              unit.unitKind,
              unit.partLabel,
              unit.label,
              unit.status,
              unit.ordinal,
              unit.articleId,
              unit.pageStart,
              unit.pageEnd,
              regionJson,
              contentJson,
              unit.contentSha256,
              unit.id
            )
          } else {
            insertUnit.run(
              unit.id,
              paper.id,
              unit.unitKind,
              unit.partLabel,
              unit.label,
              unit.status,
              unit.ordinal,
              unit.articleId,
              unit.pageStart,
              unit.pageEnd,
              regionJson,
              contentJson,
              unit.contentSha256
            )
          }
        }
      })()
    } catch (error) {
      failed.push({ id: entry.id, reason: `写入整卷结构失败：${reasonOf(error)}` })
    }
  }

  return { failed }
}
