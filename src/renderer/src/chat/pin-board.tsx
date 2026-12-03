import { useEffect, useMemo, useRef, useState } from 'react'
import type { Pin, PinBoard, PinTargetKind } from '../../../shared/pins'
import { SlideDrawer } from '../components/motion/SlideDrawer'
import { SlidingIndicator } from '../components/motion/SlidingIndicator'
import { SmoothCurtain } from '../components/motion/SmoothCurtain'
import { dropPinRow, mergePinRows, type PinRow } from './pin-rows'
import { pinExcerpt, pinProvenanceText, pinSourceIssueText, targetLabel } from './pin-text'

export type PinTab = 'thread' | 'unfiled'
type FileTargetKind = Exclude<PinTargetKind, 'unfiled'>

/**
 * 右侧钉板。收起时是一条 44px 的磁吸拉手（带未归档徽章），点开占 336px。
 * 抽屉本体走 SlideDrawer 的纯合成层滑出，随时可被打断；归位或丢弃的卡片
 * 先用 SmoothCurtain 把高度收起来再移出列表，撤销后同一张卡原地展开。
 * 「当前对话」只列已归位的钉住，「未归档」是全局暂存；两边卡片给的动作不同。
 */
export function PinBoardPanel({
  board,
  open,
  tab,
  threadEntryId,
  busyPinId,
  freshPinIds,
  onOpen,
  onClose,
  onSelectTab,
  onOpenSource,
  onChangeTarget,
  onDelete,
  onFile,
  onFileAll,
  onViewEntry
}: {
  board: PinBoard
  open: boolean
  tab: PinTab
  /** 当前对话挂的词条；页脚「在词条中查看」在没有钉到词条时用它。 */
  threadEntryId: string | null
  busyPinId: string | null
  freshPinIds: readonly string[]
  /** 边缘磁吸拉手：有当前对话钉住就看当前对话，否则直接看未归档。 */
  onOpen: () => void
  onClose: () => void
  onSelectTab: (tab: PinTab) => void
  onOpenSource: (pin: Pin) => void
  onChangeTarget: (pin: Pin) => void
  onDelete: (pin: Pin) => void
  onFile: (pin: Pin, kind: FileTargetKind) => void
  onFileAll: () => void
  onViewEntry: (entryId: string) => void
}) {
  const total = board.threadPins.length + board.unfiledCount
  const pins = useMemo(
    () => (tab === 'thread' ? board.threadPins : board.unfiledPins),
    [board, tab]
  )
  // 行快照比 pins 多留一帧：消失的卡片先把高度收起来，再从这里拿掉。
  const [rows, setRows] = useState<PinRow[]>(() =>
    pins.map((pin) => ({ pin, open: true }))
  )
  const tabsRef = useRef<HTMLDivElement>(null)
  const lastTab = useRef(tab)

  useEffect(() => {
    // 换分类是整列换内容，不是某几条消失：直接换成新列表，
    // 否则会先给旧 tab 的每张卡补一帧退场，两个 tab 的卡片同屏 240ms。
    if (lastTab.current !== tab) {
      lastTab.current = tab
      setRows(pins.map((pin) => ({ pin, open: true })))
      return
    }
    setRows((previous) => mergePinRows(previous, pins))
  }, [pins, tab])

  const entryTarget =
    board.threadPins.find((pin) => pin.target.kind === 'entry')?.target ?? null
  const viewEntryId =
    entryTarget?.kind === 'entry' ? entryTarget.entryId : threadEntryId

  return (
    <aside
      className="pin-board"
      aria-label="钉板"
      data-open={open ? 'true' : 'false'}
    >
      <button
        type="button"
        className="pin-board-handle"
        aria-label={`钉板 ${total} · 当前对话 ${board.threadPins.length} · 未归档 ${board.unfiledCount}`}
        aria-expanded={open}
        // 抽屉铺开时拉手只是一层垫底的装饰，不能再被 Tab 或读屏拿到。
        aria-hidden={open ? true : undefined}
        inert={open ? true : undefined}
        onClick={onOpen}
      >
        <span className="pin-board-count">{total}</span>
        <span className="pin-board-label">钉板</span>
        {total > 0 ? <span className="pin-board-dot" aria-hidden="true" /> : null}
      </button>

      <SlideDrawer
        open={open}
        className="pin-board-open"
        exitDurationMs={320}
        aria-label="钉板内容"
        role="group"
      >
        <header className="pin-board-head">
          <div className="pin-board-tabs" role="tablist" aria-label="钉板分类" ref={tabsRef}>
            <SlidingIndicator
              axis="x"
              activeKey={tab}
              containerRef={tabsRef}
              activeSelector='[role="tab"][aria-selected="true"]'
            />
            <button
              type="button"
              role="tab"
              className="pin-board-tab"
              aria-selected={tab === 'thread'}
              onClick={() => onSelectTab('thread')}
            >
              当前对话 {board.threadPins.length}
            </button>
            <button
              type="button"
              role="tab"
              className="pin-board-tab"
              aria-selected={tab === 'unfiled'}
              onClick={() => onSelectTab('unfiled')}
            >
              未归档 {board.unfiledCount}
            </button>
          </div>
          <button
            type="button"
            className="pin-board-fold"
            aria-label="关闭钉板"
            onClick={onClose}
          >
            关闭
          </button>
        </header>

        <div className="pin-board-list" role="tabpanel">
          {rows.length === 0 ? (
            <p className="pin-board-empty">
              {tab === 'unfiled' ? '没有未归档' : '当前对话还没有钉住'}
            </p>
          ) : (
            rows.map((row) => (
              <SmoothCurtain
                key={row.pin.id}
                open={row.open}
                unmountClosed
                onCollapsed={() =>
                  setRows((previous) => dropPinRow(previous, row.pin.id))
                }
                className="pin-card-curtain"
              >
                <PinCard
                  pin={row.pin}
                  tab={tab}
                  busy={busyPinId === row.pin.id}
                  fresh={freshPinIds.includes(row.pin.id)}
                  onOpenSource={onOpenSource}
                  onChangeTarget={onChangeTarget}
                  onDelete={onDelete}
                  onFile={onFile}
                />
              </SmoothCurtain>
            ))
          )}
        </div>

        {rows.length > 0 || (tab === 'thread' && viewEntryId !== null) ? (
          <footer className="pin-board-foot">
            {rows.length === 0 ? null : (
              <span className="pin-board-foot-text">
                {tab === 'thread'
                  ? `当前对话已钉 ${board.threadPins.length} 条`
                  : `未归档 ${board.unfiledCount} 条 · 不计入收集`}
              </span>
            )}
            {tab === 'thread' ? (
              viewEntryId === null ? null : (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => onViewEntry(viewEntryId)}
                >
                  在词条中查看
                </button>
              )
            ) : (
              <button type="button" className="button button-small" onClick={onFileAll}>
                全部归位
              </button>
            )}
          </footer>
        ) : null}
      </SlideDrawer>
    </aside>
  )
}

function PinCard({
  pin,
  tab,
  busy,
  fresh,
  onOpenSource,
  onChangeTarget,
  onDelete,
  onFile
}: {
  pin: Pin
  tab: PinTab
  busy: boolean
  fresh: boolean
  onOpenSource: (pin: Pin) => void
  onChangeTarget: (pin: Pin) => void
  onDelete: (pin: Pin) => void
  onFile: (pin: Pin, kind: FileTargetKind) => void
}) {
  const sourceIssue = pinSourceIssueText(pin.sourceStatus)
  return (
    <article
      className="pin-card"
      data-pin-id={pin.id}
      data-fresh={fresh ? 'true' : 'false'}
    >
      <p className="pin-card-excerpt" title={pin.capturedText}>
        {pinExcerpt(pin.capturedText)}
      </p>
      <p className="pin-card-provenance">
        <span>{pinProvenanceText(pin)}</span>
        <span className="pin-card-target">{targetLabel(pin.target)}</span>
      </p>
      {pin.provenance.sourceSentence === null ? null : (
        <p className="pin-card-source" title={pin.provenance.sourceSentence.text}>
          当时原句：{pin.provenance.sourceSentence.text}
        </p>
      )}
      {sourceIssue === null ? null : (
        <p className="pin-card-dead">{sourceIssue}</p>
      )}
      <div className="pin-card-actions">
        {tab === 'thread' ? (
          <>
            <button
              type="button"
              className="pin-card-action"
              disabled={busy || sourceIssue !== null}
              title={sourceIssue ?? undefined}
              onClick={() => onOpenSource(pin)}
            >
              看原对话
            </button>
            <button
              type="button"
              className="pin-card-action"
              disabled={busy}
              onClick={() => onChangeTarget(pin)}
            >
              换落点
            </button>
            <button
              type="button"
              className="pin-card-action pin-card-danger"
              disabled={busy}
              onClick={() => onDelete(pin)}
            >
              删除
            </button>
          </>
        ) : (
          <>
            {sourceIssue !== null && (
              <button type="button" className="pin-card-action" disabled title={sourceIssue}>
                看原对话
              </button>
            )}
            <button
              type="button"
              className="pin-card-action"
              disabled={busy}
              onClick={() => onFile(pin, 'entry')}
            >
              归到词条
            </button>
            <button
              type="button"
              className="pin-card-action"
              disabled={busy}
              onClick={() => onFile(pin, 'article')}
            >
              归到文章
            </button>
            <button
              type="button"
              className="pin-card-action pin-card-danger"
              disabled={busy}
              onClick={() => onDelete(pin)}
            >
              丢弃
            </button>
          </>
        )}
      </div>
    </article>
  )
}
