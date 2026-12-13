import { app } from 'electron'
import { accessSync, constants, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

function writableDirectory(path: string): boolean {
  try {
    mkdirSync(path, { recursive: true })
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function installDirectory(): string {
  return dirname(app.getPath('exe'))
}

// 判断是否开发模式。只信 app.isPackaged 不够：electron-vite dev 用
// `electron .` 启动时，部分 Electron 版本仍会返回 true，导致误用打包版路径
// （去 node_modules\electron\dist\resources 里找 app-update.yml、把日志写进 dist）。
// 主进程注入了渲染层开发服务器地址时，一律按开发模式处理。
export function isDevMode(): boolean {
  if (!app.isPackaged) return true
  const devServerUrl = (process.env.ELECTRON_RENDERER_URL || process.env.VITE_DEV_SERVER_URL || '').trim()
  return Boolean(devServerUrl)
}

export function defaultOutputDirectory(): string {
  if (isDevMode()) return join(resolve(app.getAppPath(), '..'), 'output')
  const preferred = join(installDirectory(), 'output')
  if (writableDirectory(preferred)) return preferred
  const fallback = join(app.getPath('videos'), 'VideoAuto2', 'output')
  writableDirectory(fallback)
  return fallback
}

export function clientLogDirectory(): string {
  if (isDevMode()) return join(resolve(app.getAppPath(), '..'), 'logs')
  const preferred = join(installDirectory(), 'logs')
  if (writableDirectory(preferred)) return preferred
  const fallback = join(app.getPath('userData'), 'logs')
  writableDirectory(fallback)
  return fallback
}
