import type {
  PaperUnitContent,
  PaperUnitKind,
  PaperUnitQuestion,
  PaperUnitStatus
} from '../../../shared/paper'
import type { PaperTextTarget } from '../../../shared/entries'
import {
  PaperTextSpan,
  splitClozeSegments,
  type PaperTextBinding
} from './paper-text'

/** 题目面板里点中的是题干还是某个选项；只带身份，落点由调用方查回。 */
export type PaperQuestionPick =
  | { kind: 'question'; itemId: string }
  | { kind: 'option'; optionId: string }

type PickConfig = {
  /** 当前选中的题干或选项 id；为空表示还没点过。 */
  activeId: string | null
  onPick: (pick: PaperQuestionPick) => void
}

function hasSelection(): boolean {
  const selection = window.getSelection()
  return selection !== null && !selection.isCollapsed && selection.toString().trim() !== ''
}

function QuestionBlock({
  question,
  pick,
  binding
}: {
  question: PaperUnitQuestion
  pick?: PickConfig
  binding?: PaperTextBinding
}) {
  const activeQuestion = pick !== undefined && pick.activeId === question.itemId
  const stemTarget: PaperTextTarget = { kind: 'question-stem', questionId: question.itemId }
  return (
    <div
      className={
        activeQuestion ? 'paper-question-item is-picked' : 'paper-question-item'
      }
      data-question-item-id={question.itemId}
      data-question-number={question.number}
      data-page={question.region.page}
    >
      <div className="paper-question-head">
        <span className="paper-question-num">{question.number}.</span>
        {pick === undefined ? (
          question.stem ? (
            <span className="paper-question-stem">
              <PaperTextSpan
                text={question.stem}
                target={stemTarget}
                from={0}
                to={question.stem.length}
                binding={binding}
              />
            </span>
          ) : null
        ) : (
          <button
            type="button"
            className="paper-question-stem paper-question-pick"
            aria-pressed={activeQuestion}
            onClick={() => {
              // 拖选收词后浏览器仍会补一次 click：有选区时不当作「点题」。
              if (hasSelection()) return
              pick.onPick({ kind: 'question', itemId: question.itemId })
            }}
          >
            {question.stem ? (
              <PaperTextSpan
                text={question.stem}
                target={stemTarget}
                from={0}
                to={question.stem.length}
                binding={binding}
              />
            ) : (
              `第 ${question.number} 题`
            )}
          </button>
        )}
      </div>
      {question.options.length > 0 ? (
        <ul
          className={
            question.layout === 'double-column'
              ? 'paper-question-options is-double-column'
              : 'paper-question-options'
          }
        >
          {question.options.map((opt) => {
            const activeOption = pick !== undefined && pick.activeId === opt.optionId
            const optionTarget: PaperTextTarget = {
              kind: 'option',
              questionId: question.itemId,
              optionId: opt.optionId
            }
            return (
              <li
                key={opt.optionId}
                className={
                  activeOption
                    ? 'paper-question-option is-picked'
                    : 'paper-question-option'
                }
                data-option-id={opt.optionId}
                data-page={opt.region.page}
              >
                {pick === undefined ? (
                  <>
                    <span className="paper-option-letter">{opt.letter}.</span>
                    <span className="paper-option-text">
                      <PaperTextSpan
                        text={opt.text}
                        target={optionTarget}
                        from={0}
                        to={opt.text.length}
                        binding={binding}
                      />
                    </span>
                  </>
                ) : (
                  <button
                    type="button"
                    className="paper-question-option-pick"
                    aria-pressed={activeOption}
                    onClick={() => {
                      if (hasSelection()) return
                      pick.onPick({ kind: 'option', optionId: opt.optionId })
                    }}
                  >
                    <span className="paper-option-letter">{opt.letter}.</span>
                    <span className="paper-option-text">
                      <PaperTextSpan
                        text={opt.text}
                        target={optionTarget}
                        from={0}
                        to={opt.text.length}
                        binding={binding}
                      />
                    </span>
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}

/** 一段非文章正文：填空正文按空缺切开，每一块单独可选，跨空缺的拖选不成立。 */
function UnitParagraph({
  text,
  paragraphId,
  unitKind,
  binding
}: {
  text: string
  paragraphId: string
  unitKind: PaperUnitKind
  binding?: PaperTextBinding
}) {
  const target: PaperTextTarget = { kind: 'unit-paragraph', paragraphId }
  const segments = unitKind === 'banked_cloze' ? splitClozeSegments(text) : [{ from: 0, to: text.length }]
  if (segments.length === 0) {
    return null
  }
  if (unitKind !== 'banked_cloze') {
    return (
      <PaperTextSpan text={text} target={target} from={0} to={text.length} binding={binding} />
    )
  }

  const parts: Array<{ kind: 'text'; from: number; to: number } | { kind: 'blank'; blank: string }> = []
  let cursor = 0
  const pattern = /___\d{1,3}___/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) {
      parts.push({ kind: 'text', from: cursor, to: match.index })
    }
    parts.push({ kind: 'blank', blank: match[1] ?? '' })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) {
    parts.push({ kind: 'text', from: cursor, to: text.length })
  }

  return (
    <>
      {parts.map((part, index) =>
        part.kind === 'blank' ? (
          <span key={index} className="paper-cloze-blank" data-blank-number={part.blank}>
            {part.blank}
          </span>
        ) : (
          <PaperTextSpan
            key={index}
            text={text}
            target={target}
            from={part.from}
            to={part.to}
            binding={binding}
          />
        )
      )}
    </>
  )
}

/** 渲染整卷或独立单元内的题面：说明、省略提示、给定首句、词库、听力题组、阅读题目与翻译中文。 */
export function PaperUnitDirectionsBlock({
  content,
  unitKind,
  status,
  binding
}: {
  content: PaperUnitContent | null
  unitKind: PaperUnitKind
  status: PaperUnitStatus
  /** 给出时这一段卷面文字可圈选、可显示已收高亮；不给时只读。 */
  binding?: PaperTextBinding
}) {
  if (!content) return null

  if (status === 'omitted' && content.omissionNotice) {
    return (
      <div className="paper-unit-omission" role="note">
        <p className="paper-unit-omission-label">原卷省略说明</p>
        <p className="paper-unit-omission-text">{content.omissionNotice}</p>
      </div>
    )
  }

  return (
    <>
      {content.passageTitle ? (
        <h3 className="paper-passage-title">{content.passageTitle}</h3>
      ) : null}
      {content.directions ? (
        <p className="paper-unit-directions">
          <PaperTextSpan
            text={content.directions}
            target={{ kind: 'directions' }}
            from={0}
            to={content.directions.length}
            binding={binding}
          />
        </p>
      ) : null}
      {unitKind === 'writing' && content.givenSentence ? (
        <blockquote className="paper-unit-given">
          <span className="paper-unit-given-tag">给定首句</span>
          <p>
            <PaperTextSpan
              text={content.givenSentence}
              target={{ kind: 'given-sentence' }}
              from={0}
              to={content.givenSentence.length}
              binding={binding}
            />
          </p>
        </blockquote>
      ) : null}
      {content.paragraphs.length > 0 ? (
        <div className="paper-unit-nonarticle-body">
          {content.paragraphs.map((p) => (
            <p key={p.id} className="reading-paragraph" data-page={p.region.page}>
              {p.letter ? <span className="paragraph-letter">{p.letter}</span> : null}
              <UnitParagraph
                text={p.text}
                paragraphId={p.id}
                unitKind={unitKind}
                binding={binding}
              />
            </p>
          ))}
        </div>
      ) : null}
      {content.wordBank.length > 0 ? (
        <section className="paper-unit-wordbank" aria-label="选词填空词库">
          <h4 className="paper-subhead">词库（{content.wordBank.length} 词）</h4>
          <ul className="paper-wordbank-grid">
            {content.wordBank.map((item) => (
              <li
                key={item.itemId}
                className="paper-wordbank-item"
                data-wordbank-item-id={item.itemId}
                data-page={item.region.page}
              >
                <span className="paper-option-letter">{item.letter}.</span>
                <span>
                  <PaperTextSpan
                    text={item.word}
                    target={{ kind: 'word-bank', wordBankItemId: item.itemId }}
                    from={0}
                    to={item.word.length}
                    binding={binding}
                  />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {unitKind === 'translation' && content.chinesePassage ? (
        <div className="paper-unit-translation">
          <p>{content.chinesePassage}</p>
        </div>
      ) : null}
    </>
  )
}

/** 渲染听力与阅读单元的题组与题目（位于阅读正文下方，单篇阅读页不渲染此块）。 */
export function PaperUnitQuestionsBlock({
  content,
  pick,
  binding
}: {
  content: PaperUnitContent | null
  /** 给出时题干与选项可点、可选中；不给时是整卷正文里的静态题面。 */
  pick?: PickConfig
  binding?: PaperTextBinding
}) {
  if (!content || content.questions.length === 0) return null

  const questionById = new Map(content.questions.map((q) => [q.itemId, q]))
  const groupedIds = new Set<string>()
  const groups = content.questionGroups
    .map((group) => {
      const items = group.questionItemIds
        .map((id) => questionById.get(id))
        .filter((q): q is PaperUnitQuestion => q !== undefined)
      for (const q of items) groupedIds.add(q.itemId)
      return { group, items }
    })
    .filter((g) => g.items.length > 0)

  const ungrouped = content.questions.filter((q) => !groupedIds.has(q.itemId))

  return (
    <section className="paper-unit-questions" aria-label="本单元题目">
      {groups.map(({ group, items }) => (
        <div key={group.groupId} className="paper-question-group" data-group-id={group.groupId}>
          <p className="paper-question-group-prompt" data-page={group.region.page}>
            <PaperTextSpan
              text={group.prompt}
              target={{ kind: 'group-prompt', groupId: group.groupId }}
              from={0}
              to={group.prompt.length}
              binding={binding}
            />
          </p>
          {items.map((q) => (
            <QuestionBlock key={q.itemId} question={q} pick={pick} binding={binding} />
          ))}
        </div>
      ))}
      {ungrouped.length > 0 ? (
        <div className="paper-question-list">
          {ungrouped.map((q) => (
            <QuestionBlock key={q.itemId} question={q} pick={pick} binding={binding} />
          ))}
        </div>
      ) : null}
    </section>
  )
}
