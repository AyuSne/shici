/**
 * 首批 21 份真实六级 PDF + 本地四级 PDF 的离线复验脚本。
 * 用法：npx vitest run src/main/pdf-import/real-pdfs.test.ts
 * 本脚本提供一个快速汇总报告，不依赖网络或模型密钥。
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const sampleFile = resolve(root, '真题PDF', '六级', '2026年6月英语六级真题(第1套).pdf')

if (!existsSync(sampleFile)) {
  console.log('未检测到本机 真题PDF 目录，跳过首批真实 PDF 离线复验。')
  process.exit(0)
}

const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx'
execFileSync(cmd, ['vitest', 'run', 'src/main/pdf-import/real-pdfs.test.ts'], {
  cwd: root,
  stdio: 'inherit'
})
