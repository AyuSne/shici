import { useId, useRef, type RefObject } from 'react'
import type {
  ReadingGlobalPreferences,
  ReadingPreferences,
  ReadingSettings
} from '../../../shared/reading'
import {
  MARGIN_NOTE_LABELS,
  MARGIN_NOTE_MODES,
  READING_FONT_SIZES,
  READING_LINE_HEIGHTS
} from '../../../shared/reading'
import { SlidingIndicator } from '../components/motion/SlidingIndicator'
import { SymmetricOverlay } from '../components/motion/SymmetricOverlay'
import { settingsLabel, settingsSourceLabel } from './settings-text'

/**
 * 自绘排版浮层：字号 / 行距两段用 SlidingIndicator 的 FLIP 白底胶囊滑动，
 * 外层用 SymmetricOverlay 做对称进退场。注释、弱高亮与全局阅读偏好仍收在同一块里，
 * 阅读时不必为了调一行字离开正文。
 */
export function ReadingSettingsPanel({
  open,
  settings,
  globals,
  error,
  onChange,
  onGlobalsChange,
  onRetry,
  panelRef
}: {
  open: boolean
  settings: ReadingSettings
  globals: ReadingGlobalPreferences
  error: string | null
  onChange: (patch: Partial<ReadingPreferences>) => void
  onGlobalsChange: (patch: Partial<ReadingGlobalPreferences>) => void
  onRetry: () => void
  panelRef: RefObject<HTMLElement | null>
}) {
  return (
    <SymmetricOverlay
      open={open}
      elementRef={panelRef}
      className="reading-settings"
      role="region"
      aria-label="阅读排版"
    >
      <p className="reading-settings-eyebrow">阅读排版</p>

      <ReadingSettingGroup
        label="字号"
        options={READING_FONT_SIZES}
        selected={settings.fontSize}
        onSelect={(fontSize) => onChange({ fontSize })}
      />
      <ReadingSettingGroup
        label="行距"
        options={READING_LINE_HEIGHTS}
        selected={settings.lineHeight}
        format={(height) => height.toFixed(1)}
        onSelect={(lineHeight) => onChange({ lineHeight })}
      />

      <label className="reading-toggle">
        <input
          type="checkbox"
          checked={settings.annotationsVisible}
          onChange={(event) => onChange({ annotationsVisible: event.target.checked })}
        />
        显示原文注释
      </label>

      <label className="reading-toggle">
        <input
          type="checkbox"
          checked={settings.weakHighlight}
          onChange={(event) => onChange({ weakHighlight: event.target.checked })}
        />
        已收集的词弱高亮
      </label>

      <p className="reading-settings-eyebrow reading-settings-global-head">全局阅读偏好</p>

      <label className="reading-toggle">
        <input
          type="checkbox"
          checked={globals.silentCollection}
          onChange={(event) => onGlobalsChange({ silentCollection: event.target.checked })}
        />
        静默圈词
      </label>

      <div className="reading-setting">
        <span className="reading-setting-label" id="reading-margin-mode-label">
          页边眉批
        </span>
        <div
          className="reading-segments"
          role="group"
          aria-labelledby="reading-margin-mode-label"
        >
          {MARGIN_NOTE_MODES.map((mode) => (
            <button
              type="button"
              key={mode}
              className="reading-segment"
              aria-pressed={globals.marginNoteMode === mode}
              onClick={() => onGlobalsChange({ marginNoteMode: mode })}
            >
              {MARGIN_NOTE_LABELS[mode]}
            </button>
          ))}
        </div>
      </div>

      <label className="reading-toggle">
        <input
          type="checkbox"
          checked={globals.lightMask}
          onChange={(event) => onGlobalsChange({ lightMask: event.target.checked })}
        />
        轻遮重读
      </label>

      <p className="reading-settings-note">
        {settingsLabel(settings)} · {settingsSourceLabel(settings.source)}
      </p>
      {error === null ? null : (
        <div className="reading-settings-error" role="alert">
          <p className="reading-settings-error-text">{error}</p>
          <button type="button" className="button button-small" onClick={onRetry}>
            再存一次
          </button>
        </div>
      )}
    </SymmetricOverlay>
  )
}

function ReadingSettingGroup<T extends number>({
  label,
  options,
  selected,
  format,
  onSelect
}: {
  label: string
  options: readonly T[]
  selected: T
  format?: (value: T) => string
  onSelect: (value: T) => void
}) {
  const labelId = useId()
  const groupRef = useRef<HTMLDivElement>(null)
  return (
    <div className="reading-setting">
      <span className="reading-setting-label" id={labelId}>
        {label}
      </span>
      <div className="reading-segments" role="group" aria-labelledby={labelId} ref={groupRef}>
        <SlidingIndicator
          axis="x"
          activeKey={selected}
          containerRef={groupRef}
          className="reading-segment-indicator"
        />
        {options.map((value) => (
          <button
            type="button"
            key={value}
            className="reading-segment"
            aria-pressed={selected === value}
            onClick={() => onSelect(value)}
          >
            {format ? format(value) : value}
          </button>
        ))}
      </div>
    </div>
  )
}
