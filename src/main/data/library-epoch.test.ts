import { describe, expect, it } from 'vitest'
import {
  beginLibraryRestore,
  currentLibraryEpoch,
  finishLibraryRestore,
  libraryEpochAccepts
} from './library-epoch'

describe('library-epoch', () => {
  it('恢复期间拒绝所有旧代次请求，成功后加一，失败后恢复原代次', () => {
    expect(currentLibraryEpoch()).toBe(0)
    expect(libraryEpochAccepts(0)).toBe(true)

    beginLibraryRestore()
    expect(libraryEpochAccepts(0)).toBe(false)
    finishLibraryRestore(true)
    expect(currentLibraryEpoch()).toBe(1)
    expect(libraryEpochAccepts(0)).toBe(false)
    expect(libraryEpochAccepts(1)).toBe(true)

    beginLibraryRestore()
    finishLibraryRestore(false)
    expect(currentLibraryEpoch()).toBe(1)
    expect(libraryEpochAccepts(1)).toBe(true)
  })
})
