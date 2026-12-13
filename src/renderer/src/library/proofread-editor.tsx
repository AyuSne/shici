import { useMemo, useState } from 'react'
import type {
  ProofreadCandidate,
  ProofreadImpactReport,
  ProofreadOptionDraft,
  ProofreadParagraphDraft,
  ProofreadQuestionDraft,
  ProofreadUnitChoice
} from '../../../shared/pdf-proofread'
import { CustomSelect, type SelectOption } from '../components/custom-select'

type ProofreadEditorProps = {
  title: string
  subtitle?: string
  initialCandidate: ProofreadCandidate
  units: readonly ProofreadUnitChoice[]
  onPreview: (candidate: ProofreadCandidate) => Promise<ProofreadImpactReport | null>
  onApply: (candidate: ProofreadCandidate) => Promise<{ ok: boolean; message?: string }>
  onCancel: () => void
}

const NEXT_OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

function nextAvailableLetter(options: readonly ProofreadOptionDraft[]): string {
  const used = new Set(options.map((o) => o.letter.trim().toUpperCase()))
  for (const letter of NEXT_OPTION_LETTERS) {
    if (!used.has(letter)) return letter
  }
  return String.fromCharCode(65 + Math.min(25, options.length))
}

function QuestionFields({
  question,
  units,
  onChange
}: {
  question: ProofreadQuestionDraft
  units: readonly ProofreadUnitChoice[]
  onChange: (next: ProofreadQuestionDraft) => void
}) {
  const unitOptions: SelectOption<string>[] = useMemo(
    () =>
      units
        .filter((u) => u.unitKind !== 'writing' && u.unitKind !== 'translation')
        .map((u) => ({ value: u.unitId, label: u.label })),
    [units]
  )

  const targetUnit = units.find((u) => u.unitId === question.targetUnitId)
  const groupOptions: SelectOption<string>[] = useMemo(() => {
    const base: SelectOption<string>[] = [{ value: '', label: '不指定题组' }]
    for (const g of targetUnit?.groups ?? []) {
      base.push({
        value: g.groupId,
        label: g.prompt.length > 44 ? `${g.prompt.slice(0, 44)}…` : g.prompt
      })
    }
    return base
  }, [targetUnit])

  const updateOption = (index: number, patch: Partial<ProofreadOptionDraft>): void => {
    const options = question.options.map((o, i) => (i === index ? { ...o, ...patch } : o))
    onChange({ ...question, options })
  }

  const moveOption = (index: number, delta: -1 | 1): void => {
    const target = index + delta
    if (target < 0 || target >= question.options.length) return
    const next = [...question.options]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item!)
    onChange({ ...question, options: next })
  }

  const addOption = (): void => {
    const letter = nextAvailableLetter(question.options)
    onChange({
      ...question,
      options: [
        ...question.options,
        {
          optionId: `${question.itemId}:opt-${Date.now()}-${letter}`,
          letter,
          text: '',
          region: question.region
        }
      ]
    })
  }

  const removeOption = (index: number): void => {
    onChange({
      ...question,
      options: question.options.filter((_, i) => i !== index)
    })
  }

  return (
    <div className="proofread-question-block">
      <div className="proofread-row-grid">
        <label className="proofread-field proofread-field-narrow">
          <span>题号</span>
          <input
            type="number"
            min={1}
            className="proofread-input"
            aria-label="题号"
            value={question.number}
            onChange={(e) => onChange({ ...question, number: Number(e.target.value) || 0 })}
          />
        </label>

        {unitOptions.length > 0 ? (
          <div className="proofread-field">
            <span>题目归属单元</span>
            <CustomSelect
              label="题目归属单元"
              options={unitOptions}
              value={question.targetUnitId}
              onChange={(nextUnitId) => {
                const nextTarget = units.find((u) => u.unitId === nextUnitId)
                onChange({
                  ...question,
                  targetUnitId: nextUnitId,
                  targetGroupId: nextTarget?.groups[0]?.groupId ?? null
                })
              }}
            />
          </div>
        ) : null}

        {groupOptions.length > 1 ? (
          <div className="proofread-field">
            <span>所属题组</span>
            <CustomSelect
              label="所属题组"
              options={groupOptions}
              value={question.targetGroupId ?? ''}
              onChange={(val) => onChange({ ...question, targetGroupId: val || null })}
            />
          </div>
        ) : null}
      </div>

      <label className="proofread-field">
        <span>题干（原卷无书面题干时可留空，不补造）</span>
        <textarea
          className="proofread-textarea"
          rows={2}
          aria-label={`第 ${question.number} 题题干`}
          value={question.stem}
          onChange={(e) => onChange({ ...question, stem: e.target.value })}
        />
      </label>

      <div className="proofread-options-head">
        <span>选项列表（{question.options.length} 项）</span>
        <button type="button" className="button button-small" onClick={addOption}>
          + 添加选项
        </button>
      </div>

      <ul className="proofread-option-editor-list" aria-label={`第 ${question.number} 题选项编辑`}>
        {question.options.map((opt, idx) => (
          <li key={opt.optionId} className="proofread-option-editor-row">
            <input
              type="text"
              maxLength={2}
              className="proofread-input proofread-letter-input"
              aria-label={`选项 ${idx + 1} 标签`}
              value={opt.letter}
              onChange={(e) => updateOption(idx, { letter: e.target.value.toUpperCase() })}
            />
            <input
              type="text"
              className="proofread-input proofread-option-text-input"
              aria-label={`选项 ${opt.letter || idx + 1} 内容`}
              value={opt.text}
              onChange={(e) => updateOption(idx, { text: e.target.value })}
            />
            <button
              type="button"
              className="button button-small"
              aria-label={`上移选项 ${opt.letter}`}
              disabled={idx === 0}
              onClick={() => moveOption(idx, -1)}
            >
              上移
            </button>
            <button
              type="button"
              className="button button-small"
              aria-label={`下移选项 ${opt.letter}`}
              disabled={idx === question.options.length - 1}
              onClick={() => moveOption(idx, 1)}
            >
              下移
            </button>
            <button
              type="button"
              className="button button-small"
              aria-label={`删除选项 ${opt.letter}`}
              onClick={() => removeOption(idx)}
            >
              删除
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ParagraphsEditor({
  paragraphs,
  showLetter,
  onChange
}: {
  paragraphs: readonly ProofreadParagraphDraft[]
  showLetter: boolean
  onChange: (next: ProofreadParagraphDraft[]) => void
}) {
  const updatePara = (index: number, patch: Partial<ProofreadParagraphDraft>): void => {
    onChange(paragraphs.map((p, i) => (i === index ? { ...p, ...patch } : p)))
  }

  const mergeWithNext = (index: number): void => {
    if (index < 0 || index >= paragraphs.length - 1) return
    const current = paragraphs[index]!
    const next = paragraphs[index + 1]!
    const joinedText = current.text.endsWith('-')
      ? `${current.text.slice(0, -1)}${next.text.trimStart()}`
      : `${current.text.trimEnd()} ${next.text.trimStart()}`
    const updated: ProofreadParagraphDraft = {
      ...current,
      text: joinedText
    }
    const result = [...paragraphs]
    result.splice(index, 2, updated)
    onChange(result)
  }

  const splitParagraph = (index: number): void => {
    const current = paragraphs[index]
    if (!current) return
    const text = current.text
    const nlIndex = text.indexOf('\n')
    let left: string
    let right: string
    if (nlIndex > 0 && nlIndex < text.length - 1) {
      left = text.slice(0, nlIndex).trimEnd()
      right = text.slice(nlIndex + 1).trimStart()
    } else {
      const mid = Math.floor(text.length / 2)
      const splitAt = text.indexOf('. ', mid)
      const pos = splitAt > 0 ? splitAt + 1 : mid
      left = text.slice(0, pos).trim()
      right = text.slice(pos).trim()
    }
    const result = [...paragraphs]
    result.splice(
      index,
      1,
      { ...current, text: left },
      {
        id: `${current.id}-split-${Date.now()}`,
        letter: null,
        text: right,
        region: current.region
      }
    )
    onChange(result)
  }

  const deleteParagraph = (index: number): void => {
    onChange(paragraphs.filter((_, i) => i !== index))
  }

  const addParagraph = (): void => {
    const fallbackRegion = paragraphs[paragraphs.length - 1]?.region ?? {
      page: 1,
      x: 0.08,
      y: 0.15,
      width: 0.84,
      height: 0.15
    }
    onChange([
      ...paragraphs,
      {
        id: `p${paragraphs.length + 1}-${Date.now()}`,
        letter: null,
        text: '',
        region: fallbackRegion
      }
    ])
  }

  return (
    <div className="proofread-paragraphs-editor">
      <div className="proofread-options-head">
        <span>正文段落（{paragraphs.length} 段，可改字、去水印、拆段或与下段合并）</span>
        <button type="button" className="button button-small" onClick={addParagraph}>
          + 新增段落
        </button>
      </div>
      {paragraphs.map((para, idx) => (
        <div key={para.id} className="proofread-para-card">
          <div className="proofread-para-head">
            <span className="proofread-para-label">
              第 {idx + 1} 段{para.letter ? `（${para.letter}）` : ''}
            </span>
            {showLetter ? (
              <input
                type="text"
                maxLength={2}
                placeholder="段标"
                className="proofread-input proofread-letter-input"
                aria-label={`第 ${idx + 1} 段段落字母`}
                value={para.letter ?? ''}
                onChange={(e) =>
                  updatePara(idx, { letter: e.target.value.trim().toUpperCase() || null })
                }
              />
            ) : null}
            <div className="proofread-para-actions">
              <button
                type="button"
                className="button button-small"
                onClick={() => splitParagraph(idx)}
              >
                拆分段落
              </button>
              <button
                type="button"
                className="button button-small"
                disabled={idx >= paragraphs.length - 1}
                onClick={() => mergeWithNext(idx)}
              >
                与下段合并
              </button>
              <button
                type="button"
                className="button button-small"
                disabled={paragraphs.length <= 1}
                onClick={() => deleteParagraph(idx)}
              >
                移除此段
              </button>
            </div>
          </div>
          <textarea
            className="proofread-textarea"
            rows={4}
            aria-label={`第 ${idx + 1} 段正文`}
            value={para.text}
            onChange={(e) => updatePara(idx, { text: e.target.value })}
          />
        </div>
      ))}
    </div>
  )
}

/**
 * 通用原页校对编辑器：
 * - 严格按原卷照录，不自动补写答案或改写；
 * - 保存前必须经过「预览差异与影响」；结构再校验不过或触及已有学习记录时禁止覆盖。
 */
export function ProofreadEditor({
  title,
  subtitle,
  initialCandidate,
  units,
  onPreview,
  onApply,
  onCancel
}: ProofreadEditorProps) {
  const [draft, setDraft] = useState<ProofreadCandidate>(initialCandidate)
  const [impact, setImpact] = useState<ProofreadImpactReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const updateDraft = (next: ProofreadCandidate): void => {
    setDraft(next)
    setImpact(null)
    setErrorMsg(null)
  }

  const handlePreview = async (): Promise<void> => {
    setBusy(true)
    setErrorMsg(null)
    try {
      const report = await onPreview(draft)
      if (!report) {
        setErrorMsg('无法生成差异预览，请重试。')
      } else {
        setImpact(report)
      }
    } finally {
      setBusy(false)
    }
  }

  const handleApply = async (): Promise<void> => {
    if (!impact?.canApply || busy) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const res = await onApply(draft)
      if (!res.ok) {
        setErrorMsg(res.message ?? '保存校对失败，原有资料未改动。')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="proofread-editor" aria-label="原页校对编辑区">
      <header className="proofread-editor-header">
        <div>
          <h3 className="proofread-editor-title">{title}</h3>
          {subtitle ? <p className="proofread-editor-sub">{subtitle}</p> : null}
        </div>
        <button type="button" className="button button-small" disabled={busy} onClick={onCancel}>
          取消校对
        </button>
      </header>

      <div className="proofread-editor-body">
        {draft.kind === 'question' ? (
          <QuestionFields
            question={draft.question}
            units={units}
            onChange={(q) => updateDraft({ ...draft, question: q })}
          />
        ) : draft.kind === 'question-group' ? (
          <div className="proofread-group-editor">
            <label className="proofread-field">
              <span>题组说明</span>
              <textarea
                className="proofread-textarea"
                rows={2}
                aria-label="题组说明"
                value={draft.group.prompt}
                onChange={(e) =>
                  updateDraft({ ...draft, group: { ...draft.group, prompt: e.target.value } })
                }
              />
            </label>
            {draft.questions.map((q, idx) => (
              <QuestionFields
                key={q.itemId}
                question={q}
                units={units}
                onChange={(nextQ) =>
                  updateDraft({
                    ...draft,
                    questions: draft.questions.map((item, i) => (i === idx ? nextQ : item))
                  })
                }
              />
            ))}
          </div>
        ) : draft.kind === 'passage' ? (
          <ParagraphsEditor
            paragraphs={draft.paragraphs}
            showLetter={draft.unitKind === 'long_match'}
            onChange={(paragraphs) => updateDraft({ ...draft, paragraphs })}
          />
        ) : draft.kind === 'word-bank' ? (
          <div className="proofread-wordbank-editor">
            <div className="proofread-options-head">
              <span>选词填空词库（{draft.wordBank.length} / 15 词）</span>
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  const used = new Set(draft.wordBank.map((w) => w.letter.toUpperCase()))
                  const nextLetter =
                    'ABCDEFGHIJKLMNO'.split('').find((ch) => !used.has(ch)) ?? 'O'
                  const fallbackRegion = draft.wordBank[0]?.region ?? {
                    page: 1,
                    x: 0.08,
                    y: 0.2,
                    width: 0.84,
                    height: 0.15
                  }
                  updateDraft({
                    ...draft,
                    wordBank: [
                      ...draft.wordBank,
                      {
                        itemId: `${draft.unitId}:wb-${Date.now()}`,
                        letter: nextLetter,
                        word: '',
                        column: 0,
                        region: fallbackRegion
                      }
                    ]
                  })
                }}
              >
                + 添加词库项
              </button>
            </div>
            <ul className="proofread-option-editor-list">
              {draft.wordBank.map((item, idx) => (
                <li key={item.itemId} className="proofread-option-editor-row">
                  <input
                    type="text"
                    maxLength={2}
                    className="proofread-input proofread-letter-input"
                    aria-label={`词库 ${idx + 1} 标签`}
                    value={item.letter}
                    onChange={(e) =>
                      updateDraft({
                        ...draft,
                        wordBank: draft.wordBank.map((w, i) =>
                          i === idx ? { ...w, letter: e.target.value.toUpperCase() } : w
                        )
                      })
                    }
                  />
                  <input
                    type="text"
                    className="proofread-input proofread-option-text-input"
                    aria-label={`词库 ${item.letter} 单词`}
                    value={item.word}
                    onChange={(e) =>
                      updateDraft({
                        ...draft,
                        wordBank: draft.wordBank.map((w, i) =>
                          i === idx ? { ...w, word: e.target.value } : w
                        )
                      })
                    }
                  />
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() =>
                      updateDraft({
                        ...draft,
                        wordBank: draft.wordBank.filter((_, i) => i !== idx)
                      })
                    }
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="proofread-unit-editor">
            <label className="proofread-field">
              <span>考试说明</span>
              <textarea
                className="proofread-textarea"
                rows={2}
                aria-label="考试说明"
                value={draft.directions ?? ''}
                onChange={(e) => updateDraft({ ...draft, directions: e.target.value || null })}
              />
            </label>
            {draft.unitKind === 'writing' ? (
              <label className="proofread-field">
                <span>给定首句</span>
                <textarea
                  className="proofread-textarea"
                  rows={2}
                  aria-label="给定首句"
                  value={draft.givenSentence ?? ''}
                  onChange={(e) =>
                    updateDraft({ ...draft, givenSentence: e.target.value || null })
                  }
                />
              </label>
            ) : null}
            {draft.unitKind === 'translation' ? (
              <label className="proofread-field">
                <span>翻译题中文原题</span>
                <textarea
                  className="proofread-textarea"
                  rows={4}
                  aria-label="翻译题中文原题"
                  value={draft.chinesePassage ?? ''}
                  onChange={(e) =>
                    updateDraft({ ...draft, chinesePassage: e.target.value || null })
                  }
                />
              </label>
            ) : null}
            {draft.paragraphs.length > 0 ||
            draft.unitKind === 'long_match' ||
            draft.unitKind === 'careful_reading' ? (
              <ParagraphsEditor
                paragraphs={draft.paragraphs}
                showLetter={draft.unitKind === 'long_match'}
                onChange={(paragraphs) => updateDraft({ ...draft, paragraphs })}
              />
            ) : null}
            {draft.questions.map((q, idx) => (
              <QuestionFields
                key={q.itemId}
                question={q}
                units={units}
                onChange={(nextQ) =>
                  updateDraft({
                    ...draft,
                    questions: draft.questions.map((item, i) => (i === idx ? nextQ : item))
                  })
                }
              />
            ))}
          </div>
        )}

        {errorMsg ? (
          <div className="pdf-import-alert" role="alert">
            {errorMsg}
          </div>
        ) : null}

        {impact ? (
          <div className="proofread-impact-box" aria-label="校对差异与影响预览">
            <div className="proofread-impact-head">
              <strong>
                差异与影响预览 · 目标：{impact.targetUnitLabel}
              </strong>
              <span
                className={`pdf-status-pill ${impact.canApply ? 'is-reliable' : 'is-needs-review'}`}
              >
                {impact.canApply ? '校验通过，可保存' : '继续待核对'}
              </span>
            </div>

            {impact.validationIssues.length > 0 ? (
              <ul className="proofread-issues-list" role="alert">
                {impact.validationIssues.map((issue, idx) => (
                  <li key={`${issue.code}-${idx}`}>{issue.message}</li>
                ))}
              </ul>
            ) : null}

            {impact.requiresSafeRevision && impact.safeRevisionReason ? (
              <div className="pdf-import-alert" role="status">
                {impact.safeRevisionReason}
              </div>
            ) : null}

            {impact.relocations.length > 0 ? (
              <ul className="proofread-relocations" aria-label="受影响的已有记录">
                {impact.relocations.map((relocation) => (
                  <li
                    key={relocation.id}
                    className={`proofread-relocation is-${relocation.action}`}
                  >
                    <span className="proofread-relocation-entry">{relocation.entryMainForm}</span>
                    <span className="proofread-relocation-surface">{relocation.surface}</span>
                    <span className="proofread-relocation-source">{relocation.sourceLabel}</span>
                    <span className="proofread-relocation-action">
                      {relocation.action === 'relocate'
                        ? '自动接回新位置'
                        : relocation.reason === 'ambiguous'
                          ? '多处能对上，保留待重新关联'
                          : relocation.reason === 'changed'
                            ? '所选词已改变，保留待重新关联'
                            : '新版找不到，保留待重新关联'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}

            {impact.diffs.length > 0 ? (
              <ul className="proofread-diff-list">
                {impact.diffs.map((diff, idx) => (
                  <li key={`${diff.label}-${idx}`} className={`proofread-diff-item is-${diff.kind}`}>
                    <strong>{diff.label}</strong>
                    {diff.before !== undefined ? (
                      <p className="proofread-diff-before">原：{diff.before}</p>
                    ) : null}
                    {diff.after !== undefined ? (
                      <p className="proofread-diff-after">改：{diff.after}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="proofread-diff-empty">未修改文字内容（确认后将按当前结构结束待核对）。</p>
            )}
          </div>
        ) : null}
      </div>

      <footer className="proofread-editor-footer">
        <button
          type="button"
          className="button button-small"
          disabled={busy}
          onClick={() => void handlePreview()}
        >
          {busy ? '正在校验…' : '预览差异与影响'}
        </button>
        <button
          type="button"
          className="button button-primary button-small"
          disabled={!impact?.canApply || busy}
          onClick={() => void handleApply()}
        >
          确认保存
        </button>
      </footer>
    </section>
  )
}
