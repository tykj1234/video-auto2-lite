// 账号状态（当前启用的供应商与是否已保存 Key）：首页、我的、电脑侧边栏卡片和设置页共用。
// 设置页保存/删除/切换供应商后调用 notifyAccountChanged()，各处的卡片立刻刷新。
import { useEffect, useState } from 'react'
import type { ProviderProfile } from '../../../shared/types'
import { accountStateOf, activeProviderOf, type AccountState } from '../../../shared/account'

export const ACCOUNT_CHANGED_EVENT = 'video2:account-changed'

export function notifyAccountChanged(): void {
  try {
    window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT))
  } catch {
    // 非浏览器环境忽略事件派发。
  }
}

export interface AccountInfo {
  loading: boolean
  state: AccountState
  provider: ProviderProfile | null
}

/** 读取当前启用的供应商并给出账号状态；设置页改了供应商后自动刷新。 */
export function useAccountInfo(): AccountInfo {
  const [info, setInfo] = useState<AccountInfo>({ loading: true, state: 'unlogged', provider: null })

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const result = await window.video2.api.providers()
        if (!alive) return
        const provider = activeProviderOf(result.providers)
        setInfo({ loading: false, state: accountStateOf(provider), provider })
      } catch {
        // 读取失败按未登录展示，不打扰用户。
        if (alive) setInfo({ loading: false, state: 'unlogged', provider: null })
      }
    }
    void load()
    const reload = () => void load()
    window.addEventListener(ACCOUNT_CHANGED_EVENT, reload)
    return () => {
      alive = false
      window.removeEventListener(ACCOUNT_CHANGED_EVENT, reload)
    }
  }, [])

  return info
}
