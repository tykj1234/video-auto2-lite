// 一条命令跑完全部自动检查：电脑版、安卓版回归、后端。全部用模拟请求，不产生供应商费用。
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const client = join(dirname(fileURLToPath(import.meta.url)), '..')
const serverApp = join(client, '..', 'server', 'app')
const python = join(client, '..', 'server', '.venv', 'Scripts', 'python.exe')

// 后端测试必须从 server/app 运行，否则 generators 等模块导入失败。
const checks = [
  ['电脑版类型检查', client, 'npm run type-check'],
  ['电脑版单测', client, 'npm run test'],
  ['电脑版构建', client, 'npm run build'],
  ['安卓版回归：类型检查、单测、构建', client, 'npm run check:mobile'],
  ['后端 pytest', serverApp, `"${python}" -m pytest ../tests -q`],
]

const failed = []
for (const [label, cwd, command] of checks) {
  console.log(`\n===== ${label} =====`)
  const result = spawnSync(command, { cwd, stdio: 'inherit', shell: true })
  if (result.status !== 0) failed.push(label)
}

console.log(failed.length ? `\n未通过 ${failed.length} 项：${failed.join('；')}` : `\n全部通过（${checks.length} 项）`)
process.exit(failed.length ? 1 : 0)
