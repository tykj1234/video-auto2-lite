import type { ClientSettings } from '../../../client/src/shared/types'

const SETTINGS_KEY = 'video2:settings:v1'

// 移动端没有本地 Lite 后端；保留非空占位令牌，界面才会正常加载供应商与并发设置。
const MOBILE_ACCESS_TOKEN = 'mobile'

const DEFAULT_SETTINGS: ClientSettings = {
  serverUrl: '',
  accessToken: MOBILE_ACCESS_TOKEN,
  downloadDir: '',
}

export function loadClientSettings(): ClientSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ClientSettings>
      return { ...DEFAULT_SETTINGS, ...parsed, accessToken: MOBILE_ACCESS_TOKEN }
    }
  } catch {
    // 本地存储不可用或内容损坏时回退默认值。
  }
  return { ...DEFAULT_SETTINGS }
}

export function saveClientSettings(value: ClientSettings): ClientSettings {
  const next: ClientSettings = { ...DEFAULT_SETTINGS, ...value, accessToken: MOBILE_ACCESS_TOKEN }
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  return next
}
