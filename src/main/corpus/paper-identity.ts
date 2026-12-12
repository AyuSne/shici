import type { ArticleKind } from '../../shared/library'

export type ExamIdentity = {
  examType: string
  examLabel: string
}

export type PaperIdentity = ExamIdentity & {
  paperId: string
  title: string
}

/**
 * 从文章 id 推导考试类型：首版随包 63 篇为 cet6，预留 cet4 同版式导入。
 * 未带显式前缀的旧测试语料默认归入六级，避免出现空考试标签。
 */
export function examIdentityFromArticleId(articleId: string): ExamIdentity {
  if (articleId.startsWith('cet4-')) {
    return { examType: 'cet4', examLabel: '四级' }
  }
  return { examType: 'cet6', examLabel: '六级' }
}

/** 由考试、场次与套次构成稳定的试卷 id 与显示名。 */
export function derivePaperIdentity(input: {
  articleId: string
  sessionKey: string
  sessionLabel: string
  examSet: number
  setLabel: string
}): PaperIdentity {
  const { examType, examLabel } = examIdentityFromArticleId(input.articleId)
  return {
    examType,
    examLabel,
    paperId: `${examType}-${input.sessionKey}-s${input.examSet}`,
    title: `${examLabel} · ${input.sessionLabel} · ${input.setLabel}`
  }
}

/**
 * 卷内单元默认顺序：长篇匹配 (0) → 仔细阅读 Passage One (1) → Passage Two (2)。
 * 其余未知标签退回按文章 ordinal 递增。
 */
export function preferredUnitOrdinal(
  kind: ArticleKind | string,
  kindLabel: string,
  fallbackOrdinal: number
): number {
  if (kind === 'long_match') return 0
  if (kindLabel.includes('Passage One')) return 1
  if (kindLabel.includes('Passage Two')) return 2
  return 10 + Math.max(0, fallbackOrdinal)
}
