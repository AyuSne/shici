import { describe, expect, it } from 'vitest'
import type { Pin } from '../../../shared/pins'
import { dropPinRow, mergePinRows, type PinRow } from './pin-rows'

function pin(id: string, capturedText = id): Pin {
  return {
    id,
    capturedText,
    start: 0,
    end: capturedText.length,
    target: { kind: 'unfiled' },
    defaultTarget: { kind: 'unfiled' },
    provenance: {
      threadId: 'thread-1',
      threadTitle: '对话',
      answerId: 'answer-1',
      turnIndex: 1,
      model: 'deepseek-flash',
      sourceSentence: null
    },
    sourceStatus: 'available',
    createdAt: '2026-12-01T08:00:00.000Z'
  }
}

function ids(rows: readonly PinRow[]): string[] {
  return rows.map((row) => row.pin.id)
}

function openFlags(rows: readonly PinRow[]): boolean[] {
  return rows.map((row) => row.open)
}

describe('mergePinRows（钉板卡片退场行快照）', () => {
  it('第一次给出钉住时全部展开', () => {
    const rows = mergePinRows([], [pin('a'), pin('b')])
    expect(ids(rows)).toEqual(['a', 'b'])
    expect(openFlags(rows)).toEqual([true, true])
  })

  it('消失的钉住留在原位并标记收起，其余保持展开', () => {
    const previous = mergePinRows([], [pin('a'), pin('b'), pin('c')])
    const rows = mergePinRows(previous, [pin('a'), pin('c')])
    expect(ids(rows)).toEqual(['a', 'b', 'c'])
    expect(openFlags(rows)).toEqual([true, false, true])
  })

  it('新钉的按服务端顺序落位，不动已有行的顺序', () => {
    const previous = mergePinRows([], [pin('a'), pin('b')])
    const rows = mergePinRows(previous, [pin('a'), pin('b'), pin('c')])
    expect(ids(rows)).toEqual(['a', 'b', 'c'])
    expect(openFlags(rows)).toEqual([true, true, true])
  })

  it('撤销把同一条钉住放回来时回到原位，不会排到末尾', () => {
    const previous = mergePinRows([], [pin('a'), pin('b'), pin('c')])
    // b 被丢弃并收合完成，行快照里只剩 a 与 c。
    const afterDrop = dropPinRow(mergePinRows(previous, [pin('a'), pin('c')]), 'b')
    expect(ids(afterDrop)).toEqual(['a', 'c'])
    // 5 秒内撤销：b 回到 a 与 c 之间，而不是追加到 c 后面。
    const restored = mergePinRows(afterDrop, [pin('a'), pin('b'), pin('c')])
    expect(ids(restored)).toEqual(['a', 'b', 'c'])
    expect(openFlags(restored)).toEqual([true, true, true])
  })

  it('撤销发生在收合途中时原地展开，不会出现第二张卡', () => {
    const previous = mergePinRows([], [pin('a'), pin('b')])
    const filed = mergePinRows(previous, [pin('a')])
    expect(openFlags(filed)).toEqual([true, false])
    const restored = mergePinRows(filed, [pin('a'), pin('b')])
    expect(ids(restored)).toEqual(['a', 'b'])
    expect(openFlags(restored)).toEqual([true, true])
  })

  it('内容变了但 id 没变时用新的钉住数据', () => {
    const previous = mergePinRows([], [pin('a', '旧')])
    const rows = mergePinRows(previous, [pin('a', '新')])
    expect(rows[0]?.pin.capturedText).toBe('新')
    expect(rows[0]?.open).toBe(true)
  })

  it('收合完成的行被拿掉，其余行原样保留', () => {
    const rows = mergePinRows([], [pin('a'), pin('b'), pin('c')])
    const leaving = mergePinRows(rows, [pin('a'), pin('c')])
    const afterDrop = dropPinRow(leaving, 'b')
    expect(ids(afterDrop)).toEqual(['a', 'c'])
    expect(openFlags(afterDrop)).toEqual([true, true])
  })

  it('列表清空时所有行都变成退场行，而不是瞬间消失', () => {
    const rows = mergePinRows([], [pin('a'), pin('b')])
    const cleared = mergePinRows(rows, [])
    expect(ids(cleared)).toEqual(['a', 'b'])
    expect(openFlags(cleared)).toEqual([false, false])
  })
})
