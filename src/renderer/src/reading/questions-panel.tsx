import type { PaperUnitContent, PaperUnitStatus } from '../../../shared/paper'
import { PaperUnitQuestionsBlock } from './paper-unit-content'
import type { PaperTextBinding } from './paper-text'
import {
  optionFocusOf,
  questionFocusOf,
  sourceFocusLabel,
  type SourceFocus
} from './source-focus'
import type { PaperQuestionPick } from './paper-unit-content'

/**
 * 抽屉里的「题目」面板：独立阅读长篇匹配与仔细阅读时，从右侧按需看这一篇的题干与选项。
 *
 * 点题干或选项只做「记住正在写的那一题」，不在正文下方追加任何常驻题目；要核对原卷版面时
 * 再切到「原卷对照」，由那里定位到这一题或这一项的真实区域。
 */
export function QuestionsPanel({
  partLabel,
  status,
  content,
  activePick,
  onPick,
  onOpenSource,
  binding
}: {
  partLabel: string
  status: PaperUnitStatus
  content: PaperUnitContent | null
  /** 当前选中的题干或选项。 */
  activePick: SourceFocus | null
  onPick: (focus: SourceFocus) => void
  onOpenSource: (focus: SourceFocus) => void
  /** 给出时题目文字可圈选、可显示已收高亮；与正文共用同一份卷面出处。 */
  binding?: PaperTextBinding
}) {
  const count = content?.questions.length ?? 0

  function handlePick(pick: PaperQuestionPick): void {
    const focus =
      pick.kind === 'question'
        ? questionFocusOf(content, pick.itemId)
        : optionFocusOf(content, pick.optionId)
    if (focus !== null) onPick(focus)
  }

  return (
    <div className="reading-questions-panel">
      <div className="reading-questions-bar">
        <p className="reading-drawer-panel-note">
          {count > 0 ? `${count} 题 · ${partLabel}` : partLabel}
          {status === 'omitted' ? ' · 原卷省略' : ''}
        </p>
        {activePick === null ? (
          <p className="reading-questions-hint">点题号或选项，可到原卷对照核对。</p>
        ) : (
          <div className="reading-questions-picked">
            <span className="reading-questions-picked-label">{sourceFocusLabel(activePick)}</span>
            <button
              type="button"
              className="button button-small"
              onClick={() => onOpenSource(activePick)}
            >
              在原卷对照中查看
            </button>
          </div>
        )}
      </div>

      <div className="reading-drawer-scroll" data-questions-scroll="true">
        {count === 0 ? (
          <p className="empty-line">本单元没有原卷题目。</p>
        ) : (
          <PaperUnitQuestionsBlock
            content={content}
            binding={binding}
            pick={{
              activeId:
                activePick === null
                  ? null
                  : activePick.kind === 'question'
                    ? activePick.itemId
                    : activePick.kind === 'option'
                      ? activePick.optionId
                      : null,
              onPick: handlePick
            }}
          />
        )}
      </div>
    </div>
  )
}
