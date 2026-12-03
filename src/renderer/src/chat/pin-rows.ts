import type { Pin } from '../../../shared/pins'

/**
 * 钉板卡片的一行。`open` 为 false 表示这条钉住已经从列表里消失，
 * 行先留在原位把高度收起来，收完再由调用方把它从快照里拿掉。
 */
export type PinRow = {
  pin: Pin
  open: boolean
}

/**
 * 把「上一帧的行」与「这一帧真实的钉住」合成下一帧的行：
 * - 还在的钉住原位更新并保持展开；
 * - 消失的钉住保留成 open=false 的退场行，位置不变，方便原地收合；
 * - 新出现的钉住按服务端给的顺序落位（插到它在 pins 里的前一条之后），
 *   撤销把同一条钉住放回来时才会回到原位，而不是永远追加到末尾。
 */
export function mergePinRows(previous: readonly PinRow[], pins: readonly Pin[]): PinRow[] {
  const live = new Map(pins.map((pin) => [pin.id, pin]))
  const rows: PinRow[] = previous.map((row) => {
    const pin = live.get(row.pin.id)
    return pin === undefined ? { pin: row.pin, open: false } : { pin, open: true }
  })
  const seen = new Set(rows.map((row) => row.pin.id))
  pins.forEach((pin, index) => {
    if (seen.has(pin.id)) return
    const before = pins
      .slice(0, index)
      .reverse()
      .find((candidate) => rows.some((row) => row.pin.id === candidate.id))
    const at =
      before === undefined
        ? 0
        : rows.findIndex((row) => row.pin.id === before.id) + 1
    rows.splice(at, 0, { pin, open: true })
    seen.add(pin.id)
  })
  return rows
}

/** 一条退场行收合完成：把它从行快照里拿掉。 */
export function dropPinRow(rows: readonly PinRow[], pinId: string): PinRow[] {
  return rows.filter((row) => row.pin.id !== pinId)
}
