import { app, dialog } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { clientLog } from './logger'
import { clientLogDirectory, isDevMode } from './runtimePaths'
import type { SettingsStore } from './settings'

const BACKEND_PORT = 8765
const execFileAsync = promisify(execFile)

export class BackendManager {
  private child: ChildProcess | null = null
  private expectedExit = new WeakSet<ChildProcess>()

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

  private ensureToken(): string {
    let token = String(this.settings.get('accessToken') || '').trim()
    if (!token) {
      token = randomBytes(32).toString('base64url')
      this.settings.set('accessToken', token)
      clientLog.info('backend', 'generated local access token')
    }
    return token
  }

  // 只看健康状态不够：升级后旧后端没退干净时，health 正常但令牌是旧的，
  // 客户端拿着新令牌去请求就会每个接口都 401（访问令牌无效）。
  private async authorized(token: string): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2000)
    try {
      const response = await fetch(`${this.baseUrl()}/api/v1/settings/providers`, {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${token}` },
      })
      return response.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  private async findPortPids(): Promise<string[]> {
    try {
      const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true })
      const pids = new Set<string>()
      for (const line of stdout.split(/\r?\n/)) {
        const match = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i)
        if (match && Number(match[1]) === BACKEND_PORT) pids.add(match[2])
      }
      return [...pids]
    } catch (error) {
      clientLog.warn('backend', 'read netstat failed', error)
      return []
    }
  }

  // 结束占用 8765 的旧内置后端。只处理本程序的后端进程，别的一概不碰。
  private async killStaleBackend(): Promise<boolean> {
    const pids = await this.findPortPids()
    let killed = false
    for (const pid of pids) {
      try {
        const { stdout } = await execFileAsync(
          'tasklist',
          ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
          { windowsHide: true },
        )
        if (!/VideoAuto2Server\.exe/i.test(stdout)) {
          clientLog.warn('backend', `port ${BACKEND_PORT} held by other process: ${stdout.trim()}`)
          continue
        }
        await execFileAsync('taskkill', ['/PID', pid, '/F'], { windowsHide: true })
        clientLog.warn('backend', `killed stale backend pid=${pid}`)
        killed = true
      } catch (error) {
        clientLog.warn('backend', `kill stale backend pid=${pid} failed`, error)
      }
    }
    return killed
  }

  private async waitPortReleased(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!(await this.healthy(400))) return
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  async ensureStarted(): Promise<boolean> {
    if (isDevMode() || !this.isLocalServer()) return true
    const token = this.ensureToken()

    if (await this.healthy()) {
      if (await this.authorized(token)) {
        clientLog.info('backend', 'existing backend detected')
        return true
      }

      clientLog.warn('backend', 'existing backend rejected access token, restarting it')
      if (!(await this.killStaleBackend())) {
        dialog.showErrorBox(
          '后端端口被占用',
          `8765 端口被其他程序占用，而且不是本程序的内置后端，无法自动重启。\n请关闭占用该端口的程序后再打开本程序。`,
        )
        return false
      }
      await this.waitPortReleased()
    }

    const exe = join(process.resourcesPath, 'server', 'VideoAuto2Server.exe')
    if (!existsSync(exe)) {
      clientLog.error('backend', new Error('bundled backend missing'), exe)
      dialog.showErrorBox('后端组件缺失', `未找到内置后端：${exe}`)
      return false
    }

    const dataDir = join(app.getPath('userData'), 'server-data')
    mkdirSync(dataDir, { recursive: true })
    clientLog.info('backend', `starting ${exe} data=${dataDir}`)

    const child = spawn(exe, [], {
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
    this.child = child

    child.stdout?.on('data', (chunk: Buffer) => {
      clientLog.info('backend', chunk.toString().trimEnd())
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      clientLog.warn('backend', chunk.toString().trimEnd())
    })
    child.on('exit', (code, signal) => {
      // 主动 stop() 触发的退出记 INFO；其余（崩溃/被系统或外部强杀）记 WARN。
      const expected = this.expectedExit.has(child)
      this.expectedExit.delete(child)
      if (expected) {
        clientLog.info('backend', `exited code=${code} signal=${signal}`)
      } else {
        clientLog.warn('backend', `exited code=${code} signal=${signal}`)
      }
      if (this.child === child) this.child = null
    })
    child.on('error', (error) => {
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

  // 换新令牌并重启内置后端：客户遇到「访问令牌无效」时一键自愈。
  async resetAccessToken(): Promise<{ token: string; restarted: boolean }> {
    const token = randomBytes(32).toString('base64url')
    this.settings.set('accessToken', token)
    clientLog.info('backend', 'access token reset')
    if (isDevMode() || !this.isLocalServer()) return { token, restarted: false }

    this.stop()
    await this.waitPortReleased()
    await this.killStaleBackend()
    const restarted = await this.ensureStarted()
    return { token, restarted }
  }

  stop(): void {
    if (!this.child) return
    clientLog.info('backend', 'stopping')
    this.expectedExit.add(this.child)
    try {
      this.child.kill()
    } catch (error) {
      clientLog.warn('backend', 'stop failed', error)
    }
    this.child = null
  }
}
