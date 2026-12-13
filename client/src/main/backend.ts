import { app, dialog } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { clientLog } from './logger'
import { clientLogDirectory, isDevMode } from './runtimePaths'
import type { SettingsStore } from './settings'

const BACKEND_PORT = 8765

export class BackendManager {
  private child: ChildProcess | null = null

  constructor(private readonly settings: SettingsStore) {}

  private baseUrl(): string {
    return `http://127.0.0.1:${BACKEND_PORT}`
  }

  private isLocalServer(): boolean {
    try {
      const url = new URL(this.settings.get('serverUrl'))
      return ['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port || 80) === BACKEND_PORT
    } catch {
      return false
    }
  }

  private async healthy(timeoutMs = 1200): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${this.baseUrl()}/api/health`, { signal: controller.signal })
      return response.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  async ensureStarted(): Promise<boolean> {
    if (isDevMode() || !this.isLocalServer()) return true
    if (await this.healthy()) {
      clientLog.info('backend', 'existing backend detected')
      return true
    }

    const exe = join(process.resourcesPath, 'server', 'VideoAuto2Server.exe')
    if (!existsSync(exe)) {
      clientLog.error('backend', new Error('bundled backend missing'), exe)
      dialog.showErrorBox('后端组件缺失', `未找到内置后端：${exe}`)
      return false
    }

    let token = String(this.settings.get('accessToken') || '').trim()
    if (!token) {
      token = randomBytes(32).toString('base64url')
      this.settings.set('accessToken', token)
      clientLog.info('backend', 'generated local access token')
    }

    const dataDir = join(app.getPath('userData'), 'server-data')
    mkdirSync(dataDir, { recursive: true })
    clientLog.info('backend', `starting ${exe} data=${dataDir}`)

    this.child = spawn(exe, [], {
      cwd: join(process.resourcesPath, 'server'),
      windowsHide: true,
      env: {
        ...process.env,
        VIDEO2_HOST: '127.0.0.1',
        VIDEO2_PORT: String(BACKEND_PORT),
        VIDEO2_ACCESS_TOKEN: token,
        VIDEO2_DATA_DIR: dataDir,
        VIDEO2_LOG_DIR: clientLogDirectory(),
        VIDEO2_APP_VERSION: app.getVersion(),
        NEWAPI_REF_MODE: 'multi',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    this.child.stdout?.on('data', (chunk: Buffer) => {
      clientLog.info('backend', chunk.toString().trimEnd())
    })
    this.child.stderr?.on('data', (chunk: Buffer) => {
      clientLog.warn('backend', chunk.toString().trimEnd())
    })
    this.child.on('exit', (code, signal) => {
      clientLog.warn('backend', `exited code=${code} signal=${signal}`)
      this.child = null
    })
    this.child.on('error', (error) => {
      clientLog.error('backend', error, 'spawn failed')
    })

    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (this.child === null) break
      if (await this.healthy()) {
        clientLog.info('backend', 'startup ready')
        return true
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    clientLog.error('backend', new Error('backend startup timeout'))
    dialog.showErrorBox(
      '后端启动失败',
      '内置后端未能在 30 秒内启动。若存在上一版本备份，将尝试自动回滚。',
    )
    return false
  }

  stop(): void {
    if (!this.child) return
    clientLog.info('backend', 'stopping')
    try {
      this.child.kill()
    } catch (error) {
      clientLog.warn('backend', 'stop failed', error)
    }
    this.child = null
  }
}
