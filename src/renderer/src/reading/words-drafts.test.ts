import { describe, expect, it } from 'vitest'
import { draftAfterSave, draftKeyFor, nextDraft } from './words-drafts'

describe('draftKeyFor', () => {
  it('同一个词在同一个单元共享一份草稿；跨单元不串', () => {
    expect(draftKeyFor('unit-a', 'article-a', 'entry-1')).toBe('unit-a:entry-1')
    expect(draftKeyFor('unit-b', 'article-a', 'entry-1')).toBe('unit-b:entry-1')
    // 单独文章没有单元时退回文章 id，不落到空身份上。
    expect(draftKeyFor(null, 'article-a', 'entry-1')).toBe('article-a:entry-1')
  })
})

describe('nextDraft', () => {
  it('每次输入都推进版本，选区跟到末尾', () => {
    const first = nextDraft(null, '第一稿')
    expect(first).toMatchObject({ text: '第一稿', revision: 1, selectionStart: 3, selectionEnd: 3 })
    const second = nextDraft(first, '第二稿更长')
    expect(second.revision).toBe(2)
    expect(second.selectionStart).toBe(5)
  })

  it('输入框给了真实光标就按它记，切范围回来不会跳到末尾', () => {
    const draft = nextDraft(null, 'harassment 是骚扰。', { start: 2, end: 8 })
    expect(draft).toMatchObject({ revision: 1, selectionStart: 2, selectionEnd: 8 })
    // 越界的光标按新正文长度收住，不留下失效区间。
    const clamped = nextDraft(draft, '短稿', { start: 9, end: 12 })
    expect(clamped).toMatchObject({ selectionStart: 2, selectionEnd: 2 })
  })
})

describe('draftAfterSave', () => {
  it('版本没变才清空，清空后版本继续前进', () => {
    const draft = nextDraft(null, '写好的内容')
    expect(draftAfterSave(draft, draft.revision)).toMatchObject({
      text: '',
      revision: draft.revision + 1,
      selectionStart: 0,
      selectionEnd: 0
    })
  })

  it('保存期间又改了：保留新稿，旧响应不清掉它', () => {
    const saved = nextDraft(null, '保存时的那一版')
    const newer = nextDraft(saved, '保存途中又改的新稿')
    expect(draftAfterSave(newer, saved.revision)).toBeNull()
  })

  it('草稿已经不在了（被清掉 / 换对象）也不凭空造一份', () => {
    expect(draftAfterSave(null, 3)).toBeNull()
  })
})
