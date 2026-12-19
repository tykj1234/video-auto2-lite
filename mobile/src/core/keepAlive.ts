// 后台保活（安卓前台服务）：长任务进行中显示常驻通知，切后台/锁屏时系统不回收进程。
// 仅安卓 App 生效，浏览器调试时全部为无操作。
import { Capacitor, registerPlugin } from '@capacitor/core'

interface KeepAlivePlugin {
  start(options: { key: string; text?: string }): Promise<{ ok: boolean }>
  stop(options: { key: string }): Promise<{ ok: boolean }>
  status(): Promise<{ keys: string[] }>
}

const plugin = registerPlugin<KeepAlivePlugin>('KeepAlive')

export interface KeepAliveApi {
  start(key: string, text?: string): Promise<{ ok: boolean }>
  stop(key: string): Promise<{ ok: boolean }>
  status(): Promise<{ keys: string[] }>
}

export const keepAliveApi: KeepAliveApi = {
  async start(key, text) {
    if (!Capacitor.isNativePlatform()) return { ok: true }
    try {
      return await plugin.start({ key, text })
    } catch {
      return { ok: false }
    }
  },
  async stop(key) {
    if (!Capacitor.isNativePlatform()) return { ok: true }
    try {
      return await plugin.stop({ key })
    } catch {
      return { ok: false }
    }
  },
  async status() {
    if (!Capacitor.isNativePlatform()) return { keys: [] }
    try {
      return await plugin.status()
    } catch {
      return { keys: [] }
    }
  },
}

/** 包一层：任务进行中开启保活，结束（含失败）自动关闭。 */
export async function withKeepAlive<T>(key: string, text: string, task: () => Promise<T>): Promise<T> {
  await keepAliveApi.start(key, text)
  try {
    return await task()
  } finally {
    await keepAliveApi.stop(key)
  }
}
