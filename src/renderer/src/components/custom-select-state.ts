/**
 * 通用无障碍自绘下拉（combobox / listbox / option）的纯状态与键盘导航逻辑。
 */

export type SelectOption<T extends string = string> = {
  value: T
  label: string
  detail?: string
  disabled?: boolean
}

export type CustomSelectState = {
  open: boolean
  activeIndex: number
}

export type SelectKeyCommand<T extends string = string> = {
  nextState: CustomSelectState
  commitValue?: T
  preventDefault: boolean
  stopPropagation: boolean
}

function firstEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  return options.findIndex((option) => !option.disabled)
}

function lastEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  for (let index = options.length - 1; index >= 0; index -= 1) {
    if (!options[index]?.disabled) return index
  }
  return -1
}

export function openSelectMenu<T extends string>(
  options: readonly SelectOption<T>[],
  selectedValue: T | null | undefined,
  edge: 'selected' | 'first' | 'last' = 'selected'
): CustomSelectState {
  const fallback = edge === 'last' ? lastEnabledIndex(options) : firstEnabledIndex(options)
  if (fallback === -1) {
    return { open: false, activeIndex: -1 }
  }
  if (edge === 'selected' && selectedValue !== null && selectedValue !== undefined) {
    const selectedIndex = options.findIndex(
      (option) => option.value === selectedValue && !option.disabled
    )
    if (selectedIndex >= 0) {
      return { open: true, activeIndex: selectedIndex }
    }
  }
  return { open: true, activeIndex: fallback }
}

export function moveSelectActiveIndex<T extends string>(
  options: readonly SelectOption<T>[],
  currentIndex: number,
  direction: 'up' | 'down' | 'first' | 'last'
): number {
  if (direction === 'first') return firstEnabledIndex(options)
  if (direction === 'last') return lastEnabledIndex(options)

  if (currentIndex < 0 || currentIndex >= options.length) {
    return direction === 'down' ? firstEnabledIndex(options) : lastEnabledIndex(options)
  }

  const step = direction === 'down' ? 1 : -1
  for (let index = currentIndex + step; index >= 0 && index < options.length; index += step) {
    if (!options[index]?.disabled) {
      return index
    }
  }
  return currentIndex
}

export function handleSelectKeyDown<T extends string>(
  options: readonly SelectOption<T>[],
  state: CustomSelectState,
  selectedValue: T | null | undefined,
  key: string,
  isComposing: boolean
): SelectKeyCommand<T> {
  if (isComposing) {
    return { nextState: state, preventDefault: false, stopPropagation: false }
  }

  if (!state.open) {
    if (key === 'ArrowDown' || key === 'Enter' || key === ' ') {
      return {
        nextState: openSelectMenu(options, selectedValue, 'selected'),
        preventDefault: true,
        stopPropagation: false
      }
    }
    if (key === 'ArrowUp') {
      return {
        nextState: openSelectMenu(
          options,
          selectedValue,
          selectedValue === null || selectedValue === undefined ? 'last' : 'selected'
        ),
        preventDefault: true,
        stopPropagation: false
      }
    }
    if (key === 'Home') {
      return {
        nextState: openSelectMenu(options, selectedValue, 'first'),
        preventDefault: true,
        stopPropagation: false
      }
    }
    if (key === 'End') {
      return {
        nextState: openSelectMenu(options, selectedValue, 'last'),
        preventDefault: true,
        stopPropagation: false
      }
    }
    return { nextState: state, preventDefault: false, stopPropagation: false }
  }

  if (key === 'ArrowDown') {
    return {
      nextState: { open: true, activeIndex: moveSelectActiveIndex(options, state.activeIndex, 'down') },
      preventDefault: true,
      stopPropagation: false
    }
  }
  if (key === 'ArrowUp') {
    return {
      nextState: { open: true, activeIndex: moveSelectActiveIndex(options, state.activeIndex, 'up') },
      preventDefault: true,
      stopPropagation: false
    }
  }
  if (key === 'Home') {
    return {
      nextState: { open: true, activeIndex: moveSelectActiveIndex(options, state.activeIndex, 'first') },
      preventDefault: true,
      stopPropagation: false
    }
  }
  if (key === 'End') {
    return {
      nextState: { open: true, activeIndex: moveSelectActiveIndex(options, state.activeIndex, 'last') },
      preventDefault: true,
      stopPropagation: false
    }
  }
  if (key === 'Enter' || key === ' ') {
    const option = options[state.activeIndex]
    if (option !== undefined && !option.disabled) {
      return {
        nextState: { open: false, activeIndex: -1 },
        commitValue: option.value,
        preventDefault: true,
        stopPropagation: false
      }
    }
    return { nextState: state, preventDefault: true, stopPropagation: false }
  }
  if (key === 'Escape') {
    return {
      nextState: { open: false, activeIndex: -1 },
      preventDefault: true,
      stopPropagation: true
    }
  }
  if (key === 'Tab') {
    return {
      nextState: { open: false, activeIndex: -1 },
      preventDefault: false,
      stopPropagation: false
    }
  }

  return { nextState: state, preventDefault: false, stopPropagation: false }
}
