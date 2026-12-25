// 账号状态判断（电脑版、安卓版共用纯函数）：软件里的“登录”就是当前启用的供应商已保存 API Key。
import type { ProviderProfile } from './types'

export type AccountState = 'unlogged' | 'default' | 'custom'

/** 取当前启用的供应商；没有启用项时返回 null。 */
export function activeProviderOf(providers: ProviderProfile[] | null | undefined): ProviderProfile | null {
  if (!Array.isArray(providers)) return null
  return providers.find((item) => item && item.active) || null
}

/**
 * 账号状态：
 * - unlogged：没启用供应商，或启用的供应商还没保存 Key；
 * - default：启用的是卧龙AI默认供应商（支持余额查询和兑换码充值）；
 * - custom：启用的是自定义供应商（不支持余额和充值）。
 */
export function accountStateOf(
  provider: Pick<ProviderProfile, 'has_api_key' | 'default_relay'> | null | undefined,
): AccountState {
  if (!provider || !provider.has_api_key) return 'unlogged'
  return provider.default_relay ? 'default' : 'custom'
}
