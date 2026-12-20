// 同行监控的运行环境：当前启用的供应商与模型目录缓存。
// 电脑版里供应商 Key 只在后端，这里只拿「有没有 Key」和模型目录，用于界面提示与费用预估。
import type { CatalogModelEntry } from '../../../shared/peerTypes'
import type { ModelPricing } from '../../../shared/types'
import { normalizeBaseUrl } from '../../../shared/peerPure'

export interface PeerProvider {
  id: string
  base_url: string
  model_ids: string[]
  /** 供应商是否已保存 Key；Key 本身不会进渲染层。 */
  has_key: boolean
}

let provider: PeerProvider | null = null
let catalog: Record<string, CatalogModelEntry> = {}
let loading: Promise<void> | null = null
let loaded = false
let refreshed = false
let version = 0
const listeners = new Set<() => void>()

/** 环境版本号：每成功加载一次加一，供界面订阅。 */
export function peerEnvVersion(): number {
  return version
}

/** 订阅环境变化（切换供应商、目录刷新后），让同步读缓存的界面（如费用预估）重新渲染。 */
export function onPeerEnvChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

async function readCatalog(): Promise<void> {
  const result = await window.video2Peer.relayCatalog()
  catalog = result.models && typeof result.models === 'object' ? result.models : {}
}

/**
 * 重新读取当前供应商和目录缓存。并发调用共用一次加载；失败时保留上次的值。
 * 目录为空且供应商已配 Key 时，向上游强制刷新一次模型目录（不计费，每次启动最多一次）。
 */
export function loadPeerEnv(): Promise<void> {
  if (loading) return loading
  loading = (async () => {
    try {
      const [profiles] = await Promise.all([
        window.video2.api.providers(),
        readCatalog().catch(() => undefined),
      ])
      const active = profiles.providers.find((item) => item.active)
      provider = active
        ? {
            id: active.id,
            base_url: active.base_url,
            model_ids: active.model_ids || [],
            has_key: Boolean(active.has_api_key),
          }
        : null
      if (!Object.keys(catalog).length && provider?.has_key && !refreshed) {
        refreshed = true
        try {
          await window.video2.api.refreshModels()
          await readCatalog()
        } catch {
          // 刷新失败不影响使用，只是暂时没有费用预估。
        }
      }
      loaded = true
      version += 1
      listeners.forEach((listener) => listener())
    } catch {
      // 读不到供应商时沿用上一次的结果，界面会提示未配置。
    } finally {
      loading = null
    }
  })()
  return loading
}

/** 首次用到时再加载，之后的调用直接返回。 */
export async function ensurePeerEnv(): Promise<void> {
  if (!loaded) await loadPeerEnv()
}

export function getActiveProvider(): PeerProvider | null {
  return provider
}

/** 供应商是否可用（已保存 Key）。 */
export function isRelayReady(): boolean {
  return Boolean(provider && provider.has_key)
}

/** 当前供应商的目录条目；地址对不上说明供应商刚切换、缓存还没跟上，按空处理。 */
export function modelsForBase(baseUrl = ''): Record<string, CatalogModelEntry> {
  if (baseUrl && provider && normalizeBaseUrl(provider.base_url) !== normalizeBaseUrl(baseUrl)) return {}
  return catalog
}

export function pricingForModel(modelId: string, baseUrl = ''): ModelPricing | null {
  const pricing = modelsForBase(baseUrl)[String(modelId || '').trim()]?.pricing
  return pricing && typeof pricing === 'object' ? pricing : null
}
