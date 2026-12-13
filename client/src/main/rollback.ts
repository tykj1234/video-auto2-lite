import { app } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { clientLog } from './logger'
import { isDevMode } from './runtimePaths'

interface RollbackState {
  version: string
  installer: string
  createdAt: string
  rollbackTriggered?: boolean
}

function statePath(): string {
  return join(app.getPath('userData'), 'update-rollback.json')
}

function readState(): RollbackState | null {
  try {
    const value = JSON.parse(readFileSync(statePath(), 'utf-8')) as RollbackState
    return value && value.installer ? value : null
  } catch {
    return null
  }
}

function writeState(state: RollbackState) {
  writeFileSync(statePath(), JSON.stringify(state, null, 2), 'utf-8')
}

export async function prepareRollbackBeforeInstall(currentVersion: string): Promise<boolean> {
  if (isDevMode()) return false
  const existing = readState()
  if (
    existing
    && existing.version === currentVersion
    && existsSync(existing.installer)
    && !existing.rollbackTriggered
  ) {
    return true
  }

  const filename = `VideoAuto2-${currentVersion}-x64-setup.exe`
  const dir = join(app.getPath('userData'), 'update-backup')
  const installer = join(dir, filename)
  mkdirSync(dir, { recursive: true })

  if (!existsSync(installer)) {
    const sources = [
      `https://gitee.com/xuanju-residence/video2/releases/download/` +
        `v${currentVersion}/${filename}`,
      `https://github.com/tykj1234/video-auto2-lite/releases/download/` +
        `v${currentVersion}/${filename}`,
    ]
    let downloaded = false
    for (const url of sources) {
      clientLog.info('rollback', `downloading backup installer ${url}`)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 90_000)
      try {
        const response = await fetch(url, { redirect: 'follow', signal: controller.signal })
        if (!response.ok) {
          clientLog.warn('rollback', `backup download failed HTTP ${response.status}`)
          continue
        }
        writeFileSync(installer, Buffer.from(await response.arrayBuffer()))
        downloaded = true
        break
      } catch (error) {
        clientLog.warn('rollback', `backup download failed ${url}`, error)
      } finally {
        clearTimeout(timer)
      }
    }
    if (!downloaded) return false
  }

  writeState({
    version: currentVersion,
    installer,
    createdAt: new Date().toISOString(),
  })
  clientLog.info('rollback', `backup ready version=${currentVersion}`)
  return true
}

export async function handleStartupRollback(healthy: boolean): Promise<boolean> {
  if (isDevMode()) return false
  const state = readState()
  if (!state) return false

  if (state.rollbackTriggered) {
    if (healthy) {
      clientLog.info('rollback', 'rolled back version started healthy')
      try {
        rmSync(state.installer, { force: true })
        rmSync(statePath(), { force: true })
      } catch {
        // 清理失败不影响使用。
      }
    }
    return false
  }

  if (healthy) {
    clientLog.info('rollback', 'updated version healthy; rollback marker cleared')
    try {
      rmSync(state.installer, { force: true })
      rmSync(statePath(), { force: true })
    } catch {
      // 清理失败不影响使用。
    }
    return false
  }

  if (!existsSync(state.installer)) {
    clientLog.error('rollback', new Error('backup installer missing'), state.installer)
    return false
  }

  writeState({ ...state, rollbackTriggered: true })
  clientLog.warn('rollback', `health failed; restoring ${state.version}`)
  try {
    spawn(state.installer, ['/S', '--updated', '--force-run'], {
      detached: true,
      stdio: 'ignore',
    }).unref()
  } catch (error) {
    clientLog.error('rollback', error, 'failed to launch backup installer')
    return false
  }
  app.quit()
  return true
}
