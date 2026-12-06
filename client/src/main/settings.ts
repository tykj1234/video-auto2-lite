import { app, dialog } from 'electron'
import Store from 'electron-store'
import { join, resolve } from 'node:path'
import type { ClientSettings } from '../shared/types'
import { defaultOutputDirectory } from './runtimePaths'

export type SettingsStore = Store<ClientSettings>

export function createSettingsStore(): SettingsStore {
  const defaultRoot = defaultOutputDirectory()
  const store = new Store<ClientSettings>({
    name: 'video2-settings',
    defaults: {
      serverUrl: 'http://127.0.0.1:8765',
      accessToken: '',
      downloadDir: defaultRoot,
    },
  })

  // 旧版本的 downloadDir 是“根目录”，实际文件写到 <根目录>\output。
  // 新版本把 downloadDir 直接当作输出目录，安装版默认 <安装目录>\output。
  const legacyDefaults = [
    resolve(app.getPath('downloads'), 'VideoAuto2').toLowerCase(),
    join(app.getPath('documents'), 'VideoAuto2').toLowerCase(),
    join(app.getPath('videos'), 'VideoAuto2').toLowerCase(),
  ]
  const currentValue = String(store.get('downloadDir') || '').trim()
  const currentRoot = currentValue.toLowerCase()
  if (!currentRoot || legacyDefaults.includes(currentRoot)) {
    store.set('downloadDir', defaultRoot)
  } else if (!/[\\/]output$/i.test(currentValue)) {
    store.set('downloadDir', join(currentValue, 'output'))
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
    title: '选择视频输出目录',
    defaultPath: current,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
}
