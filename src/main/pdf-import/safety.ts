import type { PdfExcludedCategory } from '../../shared/pdf-preview'

/**
 * 答案、解析、范文、参考译文与疑似混入的安全识别规则。
 * 严格区分：
 * - 必须保留的原题内容：Answer Sheet 1/2 提示、作文给定句、翻译题中文原题、听力省略说明
 * - 必须排除的合订本后半区：参考答案、标准答案、答案与解析、参考范文、参考译文、听力原文
 * - 必须隔离的题面内疑似混入：行内答案标记、解析块、连续答案速查串
 */

const SAFE_ORIGINAL_PROMPT_PATTERNS = [
  /\bAnswer\s+Sheet\s*[12]?\b/i,
  /^Directions\s*:/i,
  /提示[:：]\s*\d{4}\s*年.*听力/,
  /本套听力内容与.*相同/,
  /Write\s+your\s+(?:essay|answer)\s+on\s+Answer\s+Sheet/i,
  /mark\s+the\s+corresponding\s+letter/i
]

const EXCLUDED_SECTION_HEADINGS: Array<{
  category: PdfExcludedCategory
  pattern: RegExp
  reason: string
}> = [
  {
    category: 'answer-key',
    pattern:
      /^(?:Part\s+[IVX]+\s*(?:&\s*[IVX]+\s*)?)?(?:参考答案与解析|参考答案|标准答案|答案速查|真题答案|试题答案|Answer\s+Key)(?:\s|$|[:：])/i,
    reason: '合订本标准答案/参考答案区，已自动排除'
  },
  {
    category: 'explanation',
    pattern: /^(?:答案与解析|答案解析|试题解析|真题解析|名师解析|详解)(?:\s|$|[:：])/,
    reason: '合订本试题解析区，已自动排除'
  },
  {
    category: 'model-essay',
    pattern: /^(?:Part\s*I\s*)?(?:参考范文|范文赏析|高分范文|写作范文|Model\s+Essay|Sample\s+Writing)(?:\s|$|[:：])/i,
    reason: '参考范文区，已自动排除'
  },
  {
    category: 'reference-translation',
    pattern: /^(?:Part\s*IV\s*)?(?:参考译文|翻译参考|标准译文|Reference\s+Translation)(?:\s|$|[:：])/i,
    reason: '参考译文区，已自动排除'
  },
  {
    category: 'listening-script',
    pattern: /^(?:Part\s*II\s*)?(?:听力原文|听力录音原文|Listening\s+Script|Tape\s*script)(?:\s|$|[:：])/i,
    reason: '听力原文区，已自动排除'
  }
]

const QUARANTINE_INLINE_PATTERNS: Array<{
  pattern: RegExp
  reason: string
}> = [
  {
    pattern: /(?:【\s*(?:参考)?答案\s*】|【\s*解析\s*】|【\s*考点\s*】|【\s*译文\s*】)/,
    reason: '题面内检测到疑似答案或解析标记，已自动隔离'
  },
  {
    pattern: /^(?:参考答案|标准答案|答案|正确答案)\s*[:：]\s*[A-O\d]/,
    reason: '题面内检测到疑似单题答案，已自动隔离'
  },
  {
    pattern: /^(?:解析|详解|答案解析|思路点拨)\s*[:：]/,
    reason: '题面内检测到疑似解析正文，已自动隔离'
  },
  {
    pattern: /\b\d{1,2}\s*[-–—]\s*\d{1,2}\s+[A-O]{3,}\b/,
    reason: '题面内检测到疑似答案速查串，已自动隔离'
  },
  {
    pattern: /[（(]\s*[√✓]\s*[)）]/,
    reason: '题面内检测到疑似勾选答案标记，已自动隔离'
  }
]

export function isProtectedOriginalPrompt(text: string): boolean {
  const trimmed = text.trim()
  return SAFE_ORIGINAL_PROMPT_PATTERNS.some((re) => re.test(trimmed))
}

export function matchExcludedSectionHeading(
  text: string
): { category: PdfExcludedCategory; reason: string } | null {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.length > 60) return null
  if (isProtectedOriginalPrompt(trimmed)) return null

  for (const rule of EXCLUDED_SECTION_HEADINGS) {
    if (rule.pattern.test(trimmed)) {
      return { category: rule.category, reason: rule.reason }
    }
  }
  return null
}

export function matchQuarantinedInlineLeak(text: string): { reason: string } | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  if (isProtectedOriginalPrompt(trimmed)) return null

  for (const rule of QUARANTINE_INLINE_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { reason: rule.reason }
    }
  }
  return null
}
