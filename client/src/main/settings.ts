import { app, dialog } from 'electron'
import Store from 'electron-store'
import { join, resolve } from 'node:path'
import type { ClientSettings } from '../shared/types'

export type SettingsStore = Store<ClientSettings>

function defaultOutputRoot(): string {
  // 开发运行默认落到项目根目录，实际视频再写入 <root>/output/日期/任务ID。
  if (!app.isPackaged) return resolve(app.getAppPath(), '..')
  return join(app.getPath('documents'), 'VideoAuto2')
}

export function createSettingsStore(): SettingsStore {
  const defaultRoot = defaultOutputRoot()
  const store = new Store<ClientSettings>({
    name: 'video2-settings',
    defaults: {
      serverUrl: 'http://127.0.0.1:8765',
      accessToken: '',
      downloadDir: defaultRoot,
    },
  })

  // 旧版本默认写到系统下载目录；只在用户没有改成其他路径时迁移。
  const legacyRoot = resolve(app.getPath('downloads'), 'VideoAuto2').toLowerCase()
  const currentRoot = String(store.get('downloadDir') || '').toLowerCase()
  if (!currentRoot || currentRoot === legacyRoot) {
    store.set('downloadDir', defaultRoot)
  }

  // 启动脚本从 server/.env 读取令牌后注入，避免每个使用方手填。
  const envToken = (process.env.VIDEO2_ACCESS_TOKEN || '').trim()
  if (envToken) store.set('accessToken', envToken)
  const envServer = (process.env.VIDEO2_SERVER_URL || '').trim()
  if (envServer) store.set('serverUrl', envServer.replace(/\/+$/, ''))
  return store
}

export async function selectDownloadDir(current: string): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: '选择视频输出根目录',
    defaultPath: current,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
}
