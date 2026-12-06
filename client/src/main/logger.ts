import { app } from 'electron'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

const MAX_BYTES = 5 * 1024 * 1024
let logFile: string | null = null

function formatDetail(detail: unknown): string {
  if (detail === undefined || detail === null) return ''
  if (detail instanceof Error) return detail.stack || detail.message
  if (typeof detail === 'string') return detail
  try {
    return JSON.stringify(detail)
  } catch {
    return String(detail)
  }
}

function rotateIfNeeded(path: string) {
  if (!existsSync(path)) return
  try {
    if (statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`)
  } catch {
    // 日志轮转失败不能影响业务。
  }
}

function clientLogDirectory(): string {
  const override = (process.env.VIDEO2_CLIENT_LOG_DIR || '').trim()
  if (override) return override
  // 开发运行时固定写回项目根目录 logs，便于和服务端日志一起排查。
  if (!app.isPackaged) return join(app.getAppPath(), '..', 'logs')
  return join(app.getPath('userData'), 'logs')
}

export function configureClientLogging(): string {
  const dir = clientLogDirectory()
  mkdirSync(dir, { recursive: true })
  logFile = join(dir, 'client.log')

  // 首次切换路径时，把旧的用户目录日志带过来。
  const legacy = join(app.getPath('userData'), 'logs', 'client.log')
  if (legacy !== logFile && existsSync(legacy) && !existsSync(logFile)) {
    try {
      copyFileSync(legacy, logFile)
    } catch {
      // 迁移失败不影响新日志。
    }
  }

  rotateIfNeeded(logFile)
  write('info', 'app', `client logging started version=${app.getVersion()}`)
  return logFile
}

export function getClientLogPath(): string {
  return logFile || join(clientLogDirectory(), 'client.log')
}

function write(level: string, scope: string, message: string) {
  const line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${message}\n`
  if (level === 'error') console.error(line.trim())
  else if (level === 'warn') console.warn(line.trim())
  else console.log(line.trim())
  if (!logFile) return
  try {
    appendFileSync(logFile, line, 'utf-8')
  } catch {
    // 日志写失败时仅保留控制台输出。
  }
}

export const clientLog = {
  info(scope: string, message: string, detail?: unknown) {
    const extra = formatDetail(detail)
    write('info', scope, extra ? `${message} ${extra}` : message)
  },
  warn(scope: string, message: string, detail?: unknown) {
    const extra = formatDetail(detail)
    write('warn', scope, extra ? `${message} ${extra}` : message)
  },
  error(scope: string, error: unknown, context?: string) {
    const message = error instanceof Error ? error.message : String(error)
    const detail = formatDetail(error)
    write('error', scope, `${context ? `${context} ` : ''}${message}\n${detail}`)
  },
}

export function openLogDirectory() {
  return dirname(getClientLogPath())
}
