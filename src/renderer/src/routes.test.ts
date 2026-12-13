import { describe, expect, it } from 'vitest'
import { parseView, routeHash, type Route, type View } from './routes'

const ROUTES: readonly Route[] = ['home', 'reading', 'entries', 'chat', 'library', 'settings']

/** 一条视图；没提到的参数都是空。 */
function view(route: Route, overrides: Partial<View> = {}): View {
  return {
    route,
    articleId: null,
    paperId: null,
    paperUnitId: null,
    paperUnitStandalone: false,
    fromPaperId: null,
    entryId: null,
    entrySentenceId: null,
    entryPaperSourceId: null,
    reselect: false,
    threadId: null,
    pinId: null,
    fromEntryId: null,
    readingFrom: null,
    readingWords: false,
    readingWordsScope: null,
    readingWordsFrom: null,
    noteId: null,
    searchParagraphId: null,
    searchSentenceOrdinal: null,
    searchQuery: null,
    ...overrides
  }
}

describe('parseView', () => {
  it('空 hash 回到首页', () => {
    expect(parseView('')).toEqual(view('home'))
  })

  it('六个视图的 hash 都能认回来', () => {
    for (const route of ROUTES) {
      expect(parseView(routeHash(route))).toEqual(view(route))
    }
  })

  it('不认识的路径回到首页', () => {
    expect(parseView('#/nope')).toEqual(view('home'))
    expect(parseView('#/library/extra/more')).toEqual(view('home'))
  })

  it('容忍缺少斜杠的写法', () => {
    expect(parseView('#library')).toEqual(view('library'))
  })

  it('阅读页带文章 id', () => {
    expect(parseView('#/reading/cet6-2024-06-s1-c1')).toEqual(
      view('reading', { articleId: 'cet6-2024-06-s1-c1' })
    )
  })

  it('阅读页没有 id 时仍是阅读页，显示空态', () => {
    expect(parseView('#/reading')).toEqual(view('reading'))
    expect(parseView('#/reading/')).toEqual(view('reading'))
  })

  it('阅读页带要定位的原句，可以顺带进入重新圈定', () => {
    expect(parseView('#/reading/a%20b?sentence=es-1')).toEqual(
      view('reading', { articleId: 'a b', entrySentenceId: 'es-1' })
    )
    expect(parseView('#/reading/a?reselect=1&sentence=es-1')).toEqual(
      view('reading', { articleId: 'a', entrySentenceId: 'es-1', reselect: true })
    )
    // 没有文章就没有可定位的原句；reselect 单独出现也不生效。
    expect(parseView('#/reading?sentence=es-1')).toEqual(view('reading'))
    expect(parseView('#/reading/a?reselect=1')).toEqual(view('reading', { articleId: 'a' }))
  })

  it('阅读页的「本篇选词」是同一篇文章下的子视图，刷新后仍从地址恢复', () => {
    expect(parseView('#/reading/a%20b/words')).toEqual(
      view('reading', { articleId: 'a b', readingWords: true, readingWordsScope: 'article' })
    )
    expect(parseView('#/reading/a/words?from=library')).toEqual(
      view('reading', {
        articleId: 'a',
        readingWords: true,
        readingWordsScope: 'article',
        readingFrom: 'library'
      })
    )
    // 直接上游单独记：页脚进来是 reader，文章库详情进来是 library；认不出时为空。
    expect(parseView('#/reading/a/words?from=library&wordsFrom=reader')).toEqual(
      view('reading', {
        articleId: 'a',
        readingWords: true,
        readingWordsScope: 'article',
        readingFrom: 'library',
        readingWordsFrom: 'reader'
      })
    )
    expect(parseView('#/reading/a/words?wordsFrom=library')).toEqual(
      view('reading', {
        articleId: 'a',
        readingWords: true,
        readingWordsScope: 'article',
        readingWordsFrom: 'library'
      })
    )
    expect(parseView('#/reading/a/words?wordsFrom=nope')).toEqual(
      view('reading', { articleId: 'a', readingWords: true, readingWordsScope: 'article' })
    )
    // 正文页不认 wordsFrom，别把子视图的上游带到正文上。
    expect(parseView('#/reading/a?wordsFrom=reader')).toEqual(
      view('reading', { articleId: 'a' })
    )
    // 子视图段认不出时不当成文章，回首页。
    expect(parseView('#/reading/a/other')).toEqual(view('home'))
    expect(parseView('#/reading/a/words/more')).toEqual(view('home'))
  })

  it('整卷的集中整理带卷、可切换的本篇与当前范围，刷新后仍从地址恢复', () => {
    expect(parseView('#/reading/paper/p1/words')).toEqual(
      view('reading', { paperId: 'p1', readingWords: true, readingWordsScope: 'paper' })
    )
    expect(parseView('#/reading/paper/p1/words?article=a1&scope=article')).toEqual(
      view('reading', {
        paperId: 'p1',
        articleId: 'a1',
        readingWords: true,
        readingWordsScope: 'article'
      })
    )
    // 没写 scope 时整卷地址默认「本卷」；article 只说明切到本篇时打开哪一篇。
    expect(parseView('#/reading/paper/p1/words?article=a1')).toEqual(
      view('reading', {
        paperId: 'p1',
        articleId: 'a1',
        readingWords: true,
        readingWordsScope: 'paper'
      })
    )
    // 单篇也可以记成「本卷」范围：切范围后刷新仍停在同一边。
    expect(parseView('#/reading/a/words?scope=paper')).toEqual(
      view('reading', {
        articleId: 'a',
        readingWords: true,
        readingWordsScope: 'paper'
      })
    )
    // 整卷的选词段也接受来源与直接上游，并把这些定位带回阅读页。
    expect(
      parseView('#/reading/paper/p1/words?article=a1&scope=article&from=library&wordsFrom=reader')
    ).toEqual(
      view('reading', {
        paperId: 'p1',
        articleId: 'a1',
        readingWords: true,
        readingWordsScope: 'article',
        readingFrom: 'library',
        readingWordsFrom: 'reader'
      })
    )
    // 从词条或搜索带来的定位跟着选词子视图走，回到阅读后回跳条才接得上。
    expect(
      parseView(
        '#/reading/paper/p1/words?article=a1&scope=article&sentence=es-1&search=2%3A1&q=zebra'
      )
    ).toEqual(
      view('reading', {
        paperId: 'p1',
        articleId: 'a1',
        entrySentenceId: 'es-1',
        readingWords: true,
        readingWordsScope: 'article',
        searchParagraphId: '2',
        searchSentenceOrdinal: 1,
        searchQuery: 'zebra'
      })
    )
    expect(parseView('#/reading/paper/p1/words?article=a1&paper=p1')).toEqual(
      view('reading', {
        paperId: 'p1',
        articleId: 'a1',
        fromPaperId: 'p1',
        readingWords: true,
        readingWordsScope: 'paper'
      })
    )
    // 多一段仍然不是合法视图；没有卷 id 的 paper 段退回阅读页空态。
    expect(parseView('#/reading/paper/p1/words/more')).toEqual(view('home'))
  })

  it('词条页带要打开的代码', () => {
    expect(parseView('#/entries/entry-1')).toEqual(view('entries', { entryId: 'entry-1' }))
    expect(parseView('#/entries/%E0%A4%A')).toEqual(view('entries'))
    expect(parseView('#/entries/a/b')).toEqual(view('home'))
  })

  it('词条页可带一条原句定位并从地址恢复', () => {
    const hash = routeHash('entries', { entryId: 'entry 1', entrySentenceId: 'sentence 1' })
    expect(hash).toBe('#/entries/entry%201?sentence=sentence%201')
    expect(parseView(hash)).toEqual(view('entries', { entryId: 'entry 1', entrySentenceId: 'sentence 1' }))
  })

  it('词条页可带一条学习内容定位并从地址恢复', () => {
    const hash = routeHash('entries', { entryId: 'entry 1', noteId: 'note 1' })
    expect(hash).toBe('#/entries/entry%201?note=note%201')
    expect(parseView(hash)).toEqual(
      view('entries', { entryId: 'entry 1', noteId: 'note 1' })
    )
    expect(parseView('#/entries?note=note-1')).toEqual(view('entries'))
  })

  it('阅读页可带普通搜索句定位与查询原文，刷新后仍能恢复', () => {
    const hash = routeHash('reading', {
      articleId: 'a',
      readingFrom: 'search',
      searchParagraphId: '2',
      searchSentenceOrdinal: 1,
      searchQuery: 'zebra'
    })
    expect(hash).toBe('#/reading/a?search=2%3A1&q=zebra&from=search')
    expect(parseView(hash)).toEqual(
      view('reading', {
        articleId: 'a',
        readingFrom: 'search',
        searchParagraphId: '2',
        searchSentenceOrdinal: 1,
        searchQuery: 'zebra'
      })
    )
    // 只落到段落（查询跨句时没有句序）。
    expect(parseView('#/reading/a?search=g1')).toEqual(
      view('reading', { articleId: 'a', searchParagraphId: 'g1' })
    )
    // 句序非法时只认段落；段落为空时不认这个定位。
    expect(parseView('#/reading/a?search=2%3Ax')).toEqual(
      view('reading', { articleId: 'a', searchParagraphId: '2' })
    )
    expect(parseView('#/reading/a?search=%3A1')).toEqual(view('reading', { articleId: 'a' }))
    // 没有文章就没有可定位的正文；本篇选词子视图把搜索定位带走，回到阅读后仍接得上回跳条与高亮。
    expect(parseView('#/reading?search=1%3A0&q=zebra')).toEqual(view('reading'))
    const wordsHash = routeHash('reading', {
      articleId: 'a',
      words: true,
      readingFrom: 'search',
      searchParagraphId: '1',
      searchSentenceOrdinal: 0,
      searchQuery: 'zebra'
    })
    expect(wordsHash).toBe('#/reading/a/words?search=1%3A0&q=zebra&from=search')
    expect(parseView(wordsHash)).toEqual(
      view('reading', {
        articleId: 'a',
        readingWords: true,
        readingWordsScope: 'article',
        readingFrom: 'search',
        searchParagraphId: '1',
        searchSentenceOrdinal: 0,
        searchQuery: 'zebra'
      })
    )
  })

  it('文章库的选中项可以从地址恢复', () => {
    expect(parseView('#/library/a%20b')).toEqual(view('library', { articleId: 'a b' }))
    expect(routeHash('library', { articleId: 'a b' })).toBe('#/library/a%20b')
  })

  it('对话页带要打开的线程，空白线程不带', () => {
    expect(parseView('#/chat')).toEqual(view('chat'))
    expect(parseView('#/chat/')).toEqual(view('chat'))
    expect(parseView('#/chat/thread-1')).toEqual(view('chat', { threadId: 'thread-1' }))
    expect(parseView('#/chat/thread%201')).toEqual(view('chat', { threadId: 'thread 1' }))
    // 编码坏了当没指定线程，多一段就回首页。
    expect(parseView('#/chat/%E0%A4%A')).toEqual(view('chat'))
    expect(parseView('#/chat/a/b')).toEqual(view('home'))
  })

  it('对话页可以带一条要回跳定位的钉住与来源词条', () => {
    expect(parseView('#/chat/thread-1?pin=pin-1&from=entry-1')).toEqual(
      view('chat', { threadId: 'thread-1', pinId: 'pin-1', fromEntryId: 'entry-1' })
    )
    expect(parseView('#/chat/thread-1?pin=pin%201')).toEqual(
      view('chat', { threadId: 'thread-1', pinId: 'pin 1' })
    )
    // 编码坏了的参数当没有，线程照常打开。
    expect(parseView('#/chat/thread-1?pin=%E0%A4%A&from=entry-1')).toEqual(
      view('chat', { threadId: 'thread-1', fromEntryId: 'entry-1' })
    )
    expect(parseView('#/chat?pin=pin-1')).toEqual(view('chat'))
  })

  it('id 按 URL 编码解回来', () => {
    expect(parseView('#/reading/a%20b')).toEqual(view('reading', { articleId: 'a b' }))
  })

  it('多出来的路径段回到首页，编码坏了当没指定文章', () => {
    expect(parseView('#/reading/a/b')).toEqual(view('home'))
    expect(parseView('#/reading/%E0%A4%A')).toEqual(view('reading'))
  })

  it('非阅读页带参数时回到首页，多余查询串不影响路由', () => {
    expect(parseView('#/home/extra')).toEqual(view('home'))
    expect(parseView('#/library?x=1')).toEqual(view('library'))
  })
})

describe('routeHash', () => {
  it('阅读页保留来源，刷新后仍能知道返回哪里', () => {
    for (const readingFrom of ['library', 'home', 'entries', 'search'] as const) {
      const hash = routeHash('reading', { articleId: 'a', readingFrom })
      expect(hash).toBe(`#/reading/a?from=${readingFrom}`)
      expect(parseView(hash)).toEqual(expect.objectContaining({ readingFrom }))
      const emptyHash = routeHash('reading', { readingFrom })
      expect(emptyHash).toBe(`#/reading?from=${readingFrom}`)
      expect(parseView(emptyHash)).toEqual(view('reading', { readingFrom }))
    }
    expect(parseView('#/reading?from=unknown')).toEqual(view('reading'))
    expect(parseView('#/reading/a?from=unknown')).toEqual(
      expect.objectContaining({ readingFrom: null })
    )
  })

  it('阅读页把文章 id 编进 hash', () => {
    expect(routeHash('reading', { articleId: 'a b' })).toBe('#/reading/a%20b')
    expect(routeHash('reading')).toBe('#/reading')
    expect(routeHash('home', { articleId: 'ignored' })).toBe('#/home')
  })

  it('阅读页的本篇选词把 words 段、来源与直接上游一起编进 hash', () => {
    expect(routeHash('reading', { articleId: 'a b', words: true })).toBe(
      '#/reading/a%20b/words'
    )
    expect(
      routeHash('reading', { articleId: 'a', words: true, readingFrom: 'library' })
    ).toBe('#/reading/a/words?from=library')
    expect(
      routeHash('reading', {
        articleId: 'a',
        words: true,
        readingFrom: 'library',
        wordsFrom: 'reader'
      })
    ).toBe('#/reading/a/words?from=library&wordsFrom=reader')
    expect(
      routeHash('reading', { articleId: 'a', words: true, wordsFrom: 'library' })
    ).toBe('#/reading/a/words?wordsFrom=library')
    // 没有文章就没有本篇选词，退回普通阅读页。
    expect(routeHash('reading', { words: true })).toBe('#/reading')
  })

  it('整卷的集中整理把卷、可切换的本篇与当前范围编进 hash', () => {
    expect(routeHash('reading', { paperId: 'p1', words: true, wordsScope: 'paper' })).toBe(
      '#/reading/paper/p1/words'
    )
    expect(
      routeHash('reading', {
        paperId: 'p1',
        articleId: 'a1',
        words: true,
        wordsScope: 'paper'
      })
    ).toBe('#/reading/paper/p1/words?article=a1')
    expect(
      routeHash('reading', {
        paperId: 'p1',
        articleId: 'a1',
        words: true,
        wordsScope: 'article'
      })
    ).toBe('#/reading/paper/p1/words?article=a1&scope=article')
    expect(
      routeHash('reading', {
        paperId: 'p1',
        articleId: 'a1',
        words: true,
        wordsScope: 'article',
        entrySentenceId: 'es-1',
        searchParagraphId: '2',
        searchSentenceOrdinal: 1,
        searchQuery: 'zebra'
      })
    ).toBe(
      '#/reading/paper/p1/words?article=a1&scope=article&sentence=es-1&search=2%3A1&q=zebra'
    )
    expect(
      routeHash('reading', { articleId: 'a', words: true, wordsScope: 'paper' })
    ).toBe('#/reading/a/words?scope=paper')
  })

  it('阅读页带上要定位的原句与重新圈定', () => {
    expect(routeHash('reading', { articleId: 'a', entrySentenceId: 'es 1' })).toBe(
      '#/reading/a?sentence=es%201'
    )
    expect(
      routeHash('reading', { articleId: 'a', entrySentenceId: 'es-1', reselect: true })
    ).toBe('#/reading/a?sentence=es-1&reselect=1')
  })

  it('本篇选词把定位原句一起带走：回到阅读后回跳条接得上，但不把「重新圈定」带进子视图', () => {
    const hash = routeHash('reading', {
      articleId: 'a',
      words: true,
      entrySentenceId: 'es-1',
      readingFrom: 'entries',
      wordsFrom: 'reader',
      reselect: true
    })
    expect(hash).toBe('#/reading/a/words?sentence=es-1&from=entries&wordsFrom=reader')
    expect(parseView(hash)).toEqual(
      view('reading', {
        articleId: 'a',
        entrySentenceId: 'es-1',
        readingWords: true,
        readingWordsScope: 'article',
        readingFrom: 'entries',
        readingWordsFrom: 'reader'
      })
    )
  })

  it('词条页把词条 id 编进 hash', () => {
    expect(routeHash('entries', { entryId: 'entry 1' })).toBe('#/entries/entry%201')
    expect(routeHash('entries')).toBe('#/entries')
  })

  it('对话页把线程 id 编进 hash', () => {
    expect(routeHash('chat', { threadId: 'thread 1' })).toBe('#/chat/thread%201')
    expect(routeHash('chat')).toBe('#/chat')
  })

  it('对话页把要回跳的钉住与来源词条编进 hash', () => {
    expect(routeHash('chat', { threadId: 'thread-1', pinId: 'pin 1', fromEntryId: 'entry 1' })).toBe(
      '#/chat/thread-1?pin=pin%201&from=entry%201'
    )
    expect(routeHash('chat', { threadId: 'thread-1', pinId: 'pin-1' })).toBe(
      '#/chat/thread-1?pin=pin-1'
    )
    expect(routeHash('chat', { threadId: 'thread-1', fromEntryId: 'entry-1' })).toBe(
      '#/chat/thread-1'
    )
  })

  it('整卷连读、卷内单篇来路与文章库选卷都可以编入和恢复', () => {
    const paperHash = routeHash('reading', {
      paperId: 'cet6-2026-06-s1',
      paperUnitId: 'cet6-2026-06-s1-c1',
      readingFrom: 'library'
    })
    expect(paperHash).toBe('#/reading/paper/cet6-2026-06-s1?unit=cet6-2026-06-s1-c1&from=library')
    expect(parseView(paperHash)).toEqual(
      view('reading', {
        paperId: 'cet6-2026-06-s1',
        paperUnitId: 'cet6-2026-06-s1-c1',
        readingFrom: 'library'
      })
    )

    const articleFromPaper = routeHash('reading', {
      articleId: 'cet6-2026-06-s1-c1',
      readingFrom: 'paper',
      fromPaperId: 'cet6-2026-06-s1'
    })
    expect(articleFromPaper).toBe(
      '#/reading/cet6-2026-06-s1-c1?from=paper&paper=cet6-2026-06-s1'
    )
    expect(parseView(articleFromPaper)).toEqual(
      view('reading', {
        articleId: 'cet6-2026-06-s1-c1',
        readingFrom: 'paper',
        fromPaperId: 'cet6-2026-06-s1'
      })
    )

    expect(routeHash('library', { paperId: 'cet6-2026-06-s1' })).toBe(
      '#/library/paper/cet6-2026-06-s1'
    )
    expect(parseView('#/library/paper/cet6-2026-06-s1')).toEqual(
      view('library', { paperId: 'cet6-2026-06-s1' })
    )

    const standaloneHash = routeHash('reading', {
      paperId: 'cet6-2026-06-s1',
      paperUnitId: 'cet6-2026-06-s1-writing',
      paperUnitStandalone: true
    })
    expect(standaloneHash).toBe(
      '#/reading/paper/cet6-2026-06-s1?unit=cet6-2026-06-s1-writing&mode=unit'
    )
    expect(parseView(standaloneHash)).toEqual(
      view('reading', {
        paperId: 'cet6-2026-06-s1',
        paperUnitId: 'cet6-2026-06-s1-writing',
        paperUnitStandalone: true
      })
    )
  })
})
