import type {
  PaperUnitContent,
  PaperUnitKind,
  PaperUnitQuestion,
  PaperUnitStatus
} from '../../../shared/paper'

/** 题目面板里点中的是题干还是某个选项；只带身份，落点由调用方查回。 */
export type PaperQuestionPick =
  | { kind: 'question'; itemId: string }
  | { kind: 'option'; optionId: string }

type PickConfig = {
  /** 当前选中的题干或选项 id；为空表示还没点过。 */
  activeId: string | null
  onPick: (pick: PaperQuestionPick) => void
}

function renderClozeText(text: string): Array<string | { blankNumber: string; key: number }> {
  const parts: Array<string | { blankNumber: string; key: number }> = []
  const re = /___(\d{1,3})___/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    parts.push({ blankNumber: match[1]!, key: key++ })
    lastIndex = re.lastIndex
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }
  return parts
}

function QuestionBlock({
  question,
  pick
}: {
  question: PaperUnitQuestion
  pick?: PickConfig
}) {
  const activeQuestion = pick !== undefined && pick.activeId === question.itemId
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
            <span className="paper-question-stem">{question.stem}</span>
          ) : null
        ) : (
          <button
            type="button"
            className="paper-question-stem paper-question-pick"
            aria-pressed={activeQuestion}
            onClick={() => pick.onPick({ kind: 'question', itemId: question.itemId })}
          >
            {question.stem || `第 ${question.number} 题`}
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
                    <span className="paper-option-text">{opt.text}</span>
                  </>
                ) : (
                  <button
                    type="button"
                    className="paper-question-option-pick"
                    aria-pressed={activeOption}
                    onClick={() => pick.onPick({ kind: 'option', optionId: opt.optionId })}
                  >
                    <span className="paper-option-letter">{opt.letter}.</span>
                    <span className="paper-option-text">{opt.text}</span>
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

/** 渲染整卷或独立单元内的题面：说明、省略提示、给定首句、词库、听力题组、阅读题目与翻译中文。 */
export function PaperUnitDirectionsBlock({
  content,
  unitKind,
  status
}: {
  content: PaperUnitContent | null
  unitKind: PaperUnitKind
  status: PaperUnitStatus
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
        <p className="paper-unit-directions">{content.directions}</p>
      ) : null}
      {unitKind === 'writing' && content.givenSentence ? (
        <blockquote className="paper-unit-given">
          <span className="paper-unit-given-tag">给定首句</span>
          <p>{content.givenSentence}</p>
        </blockquote>
      ) : null}
      {content.paragraphs.length > 0 ? (
        <div className="paper-unit-nonarticle-body">
          {content.paragraphs.map((p) => (
            <p key={p.id} className="reading-paragraph" data-page={p.region.page}>
              {p.letter ? <span className="paragraph-letter">{p.letter}</span> : null}
              {unitKind === 'banked_cloze'
                ? renderClozeText(p.text).map((part) =>
                    typeof part === 'string' ? (
                      part
                    ) : (
                      <span
                        key={part.key}
                        className="paper-cloze-blank"
                        data-blank-number={part.blankNumber}
                      >
                        {part.blankNumber}
                      </span>
                    )
                  )
                : p.text}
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
                <span>{item.word}</span>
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
  pick
}: {
  content: PaperUnitContent | null
  /** 给出时题干与选项可点、可选中；不给时是整卷正文里的静态题面。 */
  pick?: PickConfig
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
            {group.prompt}
          </p>
          {items.map((q) => (
            <QuestionBlock key={q.itemId} question={q} pick={pick} />
          ))}
        </div>
      ))}
      {ungrouped.length > 0 ? (
        <div className="paper-question-list">
          {ungrouped.map((q) => (
            <QuestionBlock key={q.itemId} question={q} pick={pick} />
          ))}
        </div>
      ) : null}
    </section>
  )
}
