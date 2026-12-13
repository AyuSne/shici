import type { WordsScope } from '../../shared/words'

export const ROUTES = ['home', 'reading', 'entries', 'chat', 'library', 'settings'] as const

export type Route = (typeof ROUTES)[number]
export type ReadingSource = 'library' | 'home' | 'entries' | 'search' | 'paper'

/**
 * 本篇选词的直接上游：从阅读页页脚进来（`reader`）还是从文章库详情进来（`library`）。
 * 它和 `readingFrom` 是两件事：`readingFrom` 是阅读页自己的来源，页脚进子视图后仍要带回
 * 阅读页，让阅读页的返回目标不被改写；直接打开或刷新地址时没有值，按 `reader` 兜底。
 */
export type WordsSource = 'reader' | 'library'

/**
 * 当前视图。阅读页要带上是哪一篇（可以再带一条要定位的原句），
 * 词条页要带上打开哪个词条，对话页可以带一条要从学习内容定位回来的钉住。
 * 刷新或重启后靠 hash 回到同一处。
 */
export type View = {
  route: Route
  /** 阅读页打开或文章库选中的文章；没有指定时为空。 */
  articleId: string | null
  /** 整卷连读或文章库选中的试卷 id；没有指定时为空。 */
  paperId: string | null
  /** 整卷连读里显式指定要跳转的单元 id；没有指定时为空。 */
  paperUnitId: string | null
  /** 仅打开单个卷内单元（写作/听力/选词填空/阅读/翻译独立视图）。 */
  paperUnitStandalone: boolean
  /** 从整卷进入单篇时记录来源试卷 id，用于「返回整卷」。 */
  fromPaperId: string | null
  /** 词条页打开的词条；没有指定时为空，词条页显示「在左边选一个词条」。 */
  entryId: string | null
  /** 对话页打开的线程；没有指定时为空，对话页是一张新的空白线程。 */
  threadId: string | null
  /** 阅读页或词条页要定位的原句。 */
  entrySentenceId: string | null
  /** 阅读页或词条页要定位的卷面出处（题干、选项或词库项）。 */
  entryPaperSourceId: string | null
  /** 词条页要定位的学习内容 id；从全局搜索点进来时用。 */
  noteId: string | null
  /** 阅读页要把这条原句的范围换掉（重新圈定）。 */
  reselect: boolean
  /**
   * 全局搜索点进文章正文时的定位：段落 id + 段内句序（0 起）。
   * 它与 `entrySentenceId` 是两回事——命中的普通句不一定被收集过，不能伪造一条原句；
   * 只落到段落时 `searchSentenceOrdinal` 为 null。
   */
  searchParagraphId: string | null
  searchSentenceOrdinal: number | null
  /** 产生这次正文定位的搜索词；刷新后仍能说清「从哪次搜索来」。 */
  searchQuery: string | null
  /** 对话页要从学习内容回跳定位的那条钉住。 */
  pinId: string | null
  /** 回跳时「回词条」要回到的词条。 */
  fromEntryId: string | null
  /** 阅读页由哪里打开，用于标明返回目标。 */
  readingFrom: ReadingSource | null
  /** 阅读页正在看的是「本篇选词」子视图，而不是正文。 */
  readingWords: boolean
  /**
   * 「本篇选词」当前的范围：整卷从「本卷」开始，单篇从「本篇」开始。
   * 不是选词子视图时为 null。
   */
  readingWordsScope: WordsScope | null
  /** 本篇选词的直接上游；直接打开或刷新时为空，界面按 `reader` 兜底。 */
  readingWordsFrom: WordsSource | null
}

export type RouteHashOptions = {
  articleId?: string | null
  /** 整卷连读或文章库选中的试卷 id。 */
  paperId?: string | null
  /** 整卷连读显式跳转的单元 id。 */
  paperUnitId?: string | null
  /** 仅打开单个卷内单元。 */
  paperUnitStandalone?: boolean
  /** 从整卷进入单篇时携带的来源试卷 id。 */
  fromPaperId?: string | null
  entryId?: string | null
  threadId?: string | null
  entrySentenceId?: string | null
  /** 卷面出处：跳回卷面那一处或词条页聚焦那一条。 */
  entryPaperSourceId?: string | null
  /** 词条页要定位的学习内容。 */
  noteId?: string | null
  /** 阅读页按全局搜索的命中段落与段内句序定位正文。 */
  searchParagraphId?: string | null
  searchSentenceOrdinal?: number | null
  /** 产生这次定位的搜索词。 */
  searchQuery?: string | null
  reselect?: boolean
  pinId?: string | null
  fromEntryId?: string | null
  readingFrom?: ReadingSource | null
  /** 阅读页进入「本篇选词」；只有带文章 id 时才成立。 */
  words?: boolean
  /** 选词子视图的范围；只从单篇进入时缺省为本篇，整卷地址缺省为本卷。 */
  wordsScope?: WordsScope | null
  /** 本篇选词的直接上游：页脚进来是 reader，文章库详情进来是 library。 */
  wordsFrom?: WordsSource | null
}

function routeOf(segment: string): Route | null {
  return (ROUTES as readonly string[]).includes(segment) ? (segment as Route) : null
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment) || null
  } catch {
    return null
  }
}

/**
 * 全局搜索的正文定位写成 `段落id[:段内句序]`。句序从 0 数，缺省或认不出时只落到段落；
 * 段落 id 为空则整个定位作废。
 */
function parseSearchTarget(
  raw: string | null
): { paragraphId: string; sentenceOrdinal: number | null } | null {
  if (raw === null || raw === '') return null
  const separator = raw.lastIndexOf(':')
  const paragraphId = decodeSegment(separator < 0 ? raw : raw.slice(0, separator))
  if (paragraphId === null) return null
  if (separator < 0) return { paragraphId, sentenceOrdinal: null }
  const rawOrdinal = raw.slice(separator + 1)
  const ordinal = Number(rawOrdinal)
  const sentenceOrdinal =
    rawOrdinal !== '' && Number.isInteger(ordinal) && ordinal >= 0 ? ordinal : null
  return { paragraphId, sentenceOrdinal }
}

/** 只解析单段参数的路由；多一段就退回首页，不吃掉粘贴进来的怪 URL。 */
function singleView(route: Route, segments: string[]): View {
  return segments.length === 1 ? blankView(route) : blankView('home')
}

function blankView(route: Route): View {
  return {
    route,
    articleId: null,
    paperId: null,
    paperUnitId: null,
    paperUnitStandalone: false,
    fromPaperId: null,
    entryId: null,
    threadId: null,
    entrySentenceId: null,
    entryPaperSourceId: null,
    noteId: null,
    reselect: false,
    searchParagraphId: null,
    searchSentenceOrdinal: null,
    searchQuery: null,
    pinId: null,
    fromEntryId: null,
    readingFrom: null,
    readingWords: false,
    readingWordsScope: null,
    readingWordsFrom: null
  }
}

/**
 * hash 形如 `#/reading/<articleId>?sentence=<id>&reselect=1`、`#/entries/<entryId>`
 * 或 `#/<route>`。多出来的路径段或认不出的路径都退回首页。
 */
export function parseView(hash: string): View {
  const withoutHash = hash.replace(/^#\/?/, '')
  const queryStart = withoutHash.indexOf('?')
  const path = queryStart < 0 ? withoutHash : withoutHash.slice(0, queryStart)
  const query = queryStart < 0 ? '' : withoutHash.slice(queryStart + 1)
  const segments = path.split('/').filter((segment) => segment !== '')

  const route = routeOf(segments[0] ?? '')
  if (route === null) {
    return blankView('home')
  }

  if (route === 'reading') {
    // `#/reading/paper/<paperId>` 是整卷连读；`#/reading/<articleId>` 是单篇正文；
    // `#/reading/<articleId>/words` 是单篇的「本篇选词」子视图。
    // 只有整卷的集中整理是四段；其余四段路径都不是合法视图。
    const paperWordsPath =
      segments.length === 4 && segments[1] === 'paper' && segments[3] === 'words'
    if (segments.length > 3 && !paperWordsPath) {
      return blankView('home')
    }
    const params = new URLSearchParams(query)
    const from = params.get('from')
    const readingFrom: ReadingSource | null =
      from === 'library' ||
      from === 'home' ||
      from === 'entries' ||
      from === 'search' ||
      from === 'paper'
        ? from
        : null
    if (segments[1] === 'paper') {
      // `#/reading/paper/<paperId>/words` 是本卷的集中整理；其余长度都不是合法视图。
      const paperWords = segments.length === 4 && segments[3] === 'words'
      if (segments.length !== 3 && !paperWords) {
        return blankView('home')
      }
      const paperId = decodeSegment(segments[2] as string)
      if (paperId === null) {
        return blankView('reading')
      }
      const unitParam = params.get('unit')
      const paperUnitId = unitParam === null ? null : decodeSegment(unitParam)
      const paperUnitStandalone = paperUnitId !== null && params.get('mode') === 'unit'
      const sourceParam = params.get('source')
      const articleParam = params.get('article')
      const articleId = paperWords && articleParam !== null ? decodeSegment(articleParam) : null
      const wordsFromParam = params.get('wordsFrom')
      const readingWordsFrom =
        wordsFromParam === 'reader' || wordsFromParam === 'library' ? wordsFromParam : null
      const scopeParam = params.get('scope')
      const sentenceParam = paperWords ? params.get('sentence') : null
      const searchTarget = paperWords ? parseSearchTarget(params.get('search')) : null
      const fromPaperParam = paperWords ? params.get('paper') : null
      return {
        ...blankView('reading'),
        paperId,
        paperUnitId,
        paperUnitStandalone,
        articleId: paperWords ? articleId : null,
        entrySentenceId:
          sentenceParam === null ? null : decodeSegment(sentenceParam),
        entryPaperSourceId: sourceParam === null ? null : decodeSegment(sourceParam),
        readingFrom: readingFrom === 'paper' ? null : readingFrom,
        readingWords: paperWords,
        readingWordsScope:
          paperWords && articleId !== null && scopeParam === 'article' ? 'article' : paperWords ? 'paper' : null,
        readingWordsFrom: paperWords ? readingWordsFrom : null,
        fromPaperId:
          fromPaperParam === null ? null : decodeSegment(fromPaperParam),
        searchParagraphId: searchTarget?.paragraphId ?? null,
        searchSentenceOrdinal: searchTarget?.sentenceOrdinal ?? null,
        searchQuery:
          searchTarget === null ? null : decodeSegment(params.get('q') ?? '')
      }
    }
    const readingWords = segments.length === 3 && segments[2] === 'words'
    if (segments.length === 3 && !readingWords) {
      return blankView('home')
    }
    const wordsFromParam = params.get('wordsFrom')
    const readingWordsFrom =
      wordsFromParam === 'reader' || wordsFromParam === 'library' ? wordsFromParam : null
    const wordsScopeParam = params.get('scope')
    if (segments.length === 1) {
      return { ...blankView('reading'), readingFrom }
    }
    const articleId = decodeSegment(segments[1] as string)
    if (articleId === null) {
      return blankView('reading')
    }
    const sentence = params.get('sentence')
    const entrySentenceId = sentence === null ? null : decodeSegment(sentence)
    const searchTarget = parseSearchTarget(params.get('search'))
    const searchQuery =
      searchTarget === null ? null : decodeSegment(params.get('q') ?? '')
    const rawFromPaper = params.get('paper')
    const fromPaperId = rawFromPaper === null ? null : decodeSegment(rawFromPaper)
    return {
      route,
      articleId,
      paperId: null,
      paperUnitId: null,
      paperUnitStandalone: false,
      fromPaperId,
      entryId: null,
      threadId: null,
      entrySentenceId,
      entryPaperSourceId: null,
      noteId: null,
      // 「本篇选词」只带回定位，不参与重新圈定：圈选永远发生在正文页。
      reselect: !readingWords && entrySentenceId !== null && params.get('reselect') === '1',
      searchParagraphId: searchTarget?.paragraphId ?? null,
      searchSentenceOrdinal: searchTarget?.sentenceOrdinal ?? null,
      searchQuery,
      pinId: null,
      fromEntryId: null,
      readingFrom,
      readingWords,
      readingWordsScope: readingWords
        ? wordsScopeParam === 'paper'
          ? 'paper'
          : 'article'
        : null,
      readingWordsFrom: readingWords ? readingWordsFrom : null
    }
  }

  if (route === 'library') {
    if (segments.length === 3 && segments[1] === 'paper') {
      return {
        ...blankView('library'),
        paperId: decodeSegment(segments[2] as string)
      }
    }
    if (segments.length > 2) return blankView('home')
    return {
      ...blankView('library'),
      articleId: segments.length === 2 ? decodeSegment(segments[1] as string) : null
    }
  }

  if (route === 'entries') {
    if (segments.length > 2) {
      return blankView('home')
    }
    if (segments.length === 1) {
      return blankView('entries')
    }
    const entryId = decodeSegment(segments[1] as string)
    const params = new URLSearchParams(query)
    return {
      ...blankView('entries'),
      entryId,
      entrySentenceId: entryId === null ? null : params.get('sentence') || null,
      entryPaperSourceId: entryId === null ? null : decodeSegment(params.get('source') ?? ''),
      noteId: entryId === null ? null : decodeSegment(params.get('note') ?? '')
    }
  }

  if (route === 'chat') {
    if (segments.length > 2) {
      return blankView('home')
    }
    if (segments.length === 1) {
      return blankView('chat')
    }
    const params = new URLSearchParams(query)
    return {
      ...blankView('chat'),
      threadId: decodeSegment(segments[1] as string),
      pinId: decodeSegment(params.get('pin') ?? ''),
      fromEntryId: decodeSegment(params.get('from') ?? '')
    }
  }

  return singleView(route, segments)
}

export function routeHash(route: Route, options: RouteHashOptions = {}): string {
  if (route === 'reading') {
    if (options.paperId) {
      if (options.words === true) {
        let hash = `#/reading/paper/${encodeURIComponent(options.paperId)}/words`
        const params: string[] = []
        if (options.articleId) {
          params.push(`article=${encodeURIComponent(options.articleId)}`)
        }
        if (options.wordsScope === 'article' && options.articleId) params.push('scope=article')
        if (options.articleId && options.entrySentenceId) {
          params.push(`sentence=${encodeURIComponent(options.entrySentenceId)}`)
        }
        if (options.articleId && options.searchParagraphId) {
          const target =
            options.searchSentenceOrdinal === null || options.searchSentenceOrdinal === undefined
              ? options.searchParagraphId
              : `${options.searchParagraphId}:${options.searchSentenceOrdinal}`
          params.push(`search=${encodeURIComponent(target)}`)
          if (options.searchQuery) {
            params.push(`q=${encodeURIComponent(options.searchQuery)}`)
          }
        }
        if (options.readingFrom && options.readingFrom !== 'paper') {
          params.push(`from=${options.readingFrom}`)
        }
        if (options.fromPaperId) params.push(`paper=${encodeURIComponent(options.fromPaperId)}`)
        if (options.wordsFrom === 'reader' || options.wordsFrom === 'library') {
          params.push(`wordsFrom=${options.wordsFrom}`)
        }
        if (params.length > 0) hash += `?${params.join('&')}`
        return hash
      }
      let hash = `#/reading/paper/${encodeURIComponent(options.paperId)}`
      const params: string[] = []
      if (options.paperUnitId) {
        params.push(`unit=${encodeURIComponent(options.paperUnitId)}`)
        if (options.paperUnitStandalone) {
          params.push('mode=unit')
        }
      }
      if (options.readingFrom && options.readingFrom !== 'paper') {
        params.push(`from=${options.readingFrom}`)
      }
      if (options.entryPaperSourceId) {
        params.push(`source=${encodeURIComponent(options.entryPaperSourceId)}`)
      }
      if (params.length > 0) hash += `?${params.join('&')}`
      return hash
    }
    const words = options.words === true && Boolean(options.articleId)
    let hash = options.articleId
      ? `#/reading/${encodeURIComponent(options.articleId)}${words ? '/words' : ''}`
      : '#/reading'
    const params: string[] = []
    // 定位回跳条跟着地址走：「本篇选词」也带上它，回到阅读后才接得上那条原句。
    if (options.articleId && options.entrySentenceId) {
      params.push(`sentence=${encodeURIComponent(options.entrySentenceId)}`)
      if (!words && options.reselect) {
        params.push('reselect=1')
      }
    }
    if (options.articleId && options.searchParagraphId) {
      const target =
        options.searchSentenceOrdinal === null || options.searchSentenceOrdinal === undefined
          ? options.searchParagraphId
          : `${options.searchParagraphId}:${options.searchSentenceOrdinal}`
      params.push(`search=${encodeURIComponent(target)}`)
      if (options.searchQuery) {
        params.push(`q=${encodeURIComponent(options.searchQuery)}`)
      }
    }
    if (options.readingFrom) params.push(`from=${options.readingFrom}`)
    if (options.fromPaperId) params.push(`paper=${encodeURIComponent(options.fromPaperId)}`)
    if (words && (options.wordsFrom === 'reader' || options.wordsFrom === 'library')) {
      params.push(`wordsFrom=${options.wordsFrom}`)
    }
    if (words && options.wordsScope === 'paper') {
      params.push('scope=paper')
    }
    if (params.length > 0) hash += `?${params.join('&')}`
    return hash
  }
  if (route === 'entries' && options.entryId) {
    const hash = `#/entries/${encodeURIComponent(options.entryId)}`
    const params: string[] = []
    if (options.entrySentenceId) {
      params.push(`sentence=${encodeURIComponent(options.entrySentenceId)}`)
    }
    if (options.entryPaperSourceId) {
      params.push(`source=${encodeURIComponent(options.entryPaperSourceId)}`)
    }
    if (options.noteId) {
      params.push(`note=${encodeURIComponent(options.noteId)}`)
    }
    return params.length === 0 ? hash : `${hash}?${params.join('&')}`
  }
  if (route === 'library') {
    if (options.paperId) {
      return `#/library/paper/${encodeURIComponent(options.paperId)}`
    }
    if (options.articleId) {
      return `#/library/${encodeURIComponent(options.articleId)}`
    }
  }
  if (route === 'chat' && options.threadId) {
    let hash = `#/chat/${encodeURIComponent(options.threadId)}`
    if (options.pinId) {
      hash += `?pin=${encodeURIComponent(options.pinId)}`
      if (options.fromEntryId) {
        hash += `&from=${encodeURIComponent(options.fromEntryId)}`
      }
    }
    return hash
  }
  return `#/${route}`
}
