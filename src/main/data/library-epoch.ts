/**
 * 本机资料库的代次：进程启动时为 0，每成功恢复一次备份就加一。
 *
 * 渲染层每个文档在启动时领到当时的代次，之后每次调用都带上它。恢复成功后
 * 代次一变，旧文档里晚到的保存、撤销、解析与确认请求就会被主进程拒绝，
 * 不会写进刚换进来的另一本库。重新载入后的新文档领到新代次，照常可用。
 */
let epoch = 0
let restoring = false

export function currentLibraryEpoch(): number {
  return epoch
}

/** 恢复一开始就进入隔离：换页、迁移与回滚期间旧的写请求一律拒绝。 */
export function beginLibraryRestore(): void {
  restoring = true
}

/** 恢复结束；成功才推进代次，失败/回滚保持原代次并重新接受旧文档。 */
export function finishLibraryRestore(restored: boolean): void {
  restoring = false
  if (restored) epoch += 1
}

export function libraryEpochAccepts(candidate: number | undefined): boolean {
  return !restoring && candidate === epoch
}
