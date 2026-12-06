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

export function defaultOutputDirectory(): string {
  if (!app.isPackaged) return join(resolve(app.getAppPath(), '..'), 'output')
  const preferred = join(installDirectory(), 'output')
  if (writableDirectory(preferred)) return preferred
  const fallback = join(app.getPath('videos'), 'VideoAuto2', 'output')
  writableDirectory(fallback)
  return fallback
}

export function clientLogDirectory(): string {
  if (!app.isPackaged) return join(resolve(app.getAppPath(), '..'), 'logs')
  const preferred = join(installDirectory(), 'logs')
  if (writableDirectory(preferred)) return preferred
  const fallback = join(app.getPath('userData'), 'logs')
  writableDirectory(fallback)
  return fallback
}
