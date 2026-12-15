/**
 * 模型服务「实际地址」的比较规则。
 *
 * 凭据属于一个连接目标：同一份已存密钥从旧地址换到新地址之前要重新确认，
 * 而只多了一个末尾斜杠、主机大小写或默认端口不算换了服务。这里只做规范化，
 * 不解析、不补全、也不发请求；还没填完的非法地址退回去空白原文，让表单
 * 在编辑途中也有稳定可比较的值。
 */
export function normalizeServiceAddress(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim()
  if (trimmed === '') {
    return ''
  }
  try {
    const url = new URL(trimmed)
    // hash 不会发给服务端，不参与「是不是同一个目的地」。
    url.hash = ''
    // 路径末尾的斜杠对模型请求是同一个落点（两类模型列表地址都会去掉它）。
    const path = url.pathname.replace(/\/+$/, '')
    url.pathname = path === '' ? '/' : path
    return url.toString().replace(/\/$/, '')
  } catch {
    return trimmed
  }
}

export function sameServiceAddress(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  return normalizeServiceAddress(a) === normalizeServiceAddress(b)
}
