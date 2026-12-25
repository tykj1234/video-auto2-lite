// 从 server/app/relay_config.py 迁移：多供应商本地存储、脱敏、能力表、默认供应商判断。
import type {
  ProviderMutationResult,
  ProviderPayload,
  ProviderProfile,
  ProviderProfilesResult,
  RelaySettings,
} from '../../../client/src/shared/types'
import { normalizeBaseUrl } from './relayClient'

const STATE_KEY = 'video2:providers:v1'
export const DEFAULT_RELAY_BASE_URL = 'https://122.51.215.66'
const DEFAULT_RELAY_URLS = new Set([DEFAULT_RELAY_BASE_URL])

export interface StoredProvider {
  id: string
  provider_name: string
  provider_type: 'newapi' | 'generic'
  base_url: string
  api_key: string
  model_ids: string[]
  ref_mode: 'multi' | 'single'
  updated_at: string
}

interface ProviderState {
  active_provider_id: string
  providers: StoredProvider[]
}

const PROVIDER_CAPABILITIES: Record<'newapi' | 'generic', Record<string, boolean | string>> = {
  newapi: {
    model_list: true,
    video_submit: true,
    file_upload: true,
    task_stats: true,
    asset_library: true,
    ref_video: true,
    ref_audio: true,
    pricing: 'local',
    balance: false,
  },
  generic: {
    model_list: true,
    video_submit: true,
    file_upload: false,
    task_stats: false,
    asset_library: false,
    ref_video: false,
    ref_audio: false,
    pricing: false,
    balance: false,
  },
}

function emptyState(): ProviderState {
  return { active_provider_id: '', providers: [] }
}

function loadState(): ProviderState {
  try {
    const raw = window.localStorage.getItem(STATE_KEY)
    if (!raw) return emptyState()
    const parsed = JSON.parse(raw) as Partial<ProviderState>
    const providers = Array.isArray(parsed.providers)
      ? parsed.providers.filter((item): item is StoredProvider => Boolean(item && typeof item === 'object'))
      : []
    return {
      active_provider_id: String(parsed.active_provider_id || ''),
      providers,
    }
  } catch {
    return emptyState()
  }
}

function saveState(state: ProviderState): void {
  window.localStorage.setItem(STATE_KEY, JSON.stringify(state))
}

function newProviderId(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
  return `p_${hex}`
}

function cleanModelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    const text = String(item ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= 200) break
  }
  return out
}

function cleanProviderType(value: unknown): 'newapi' | 'generic' {
  const text = String(value || 'newapi').trim().toLowerCase()
  return text === 'generic' ? 'generic' : 'newapi'
}

function cleanRefMode(value: unknown): 'multi' | 'single' {
  return String(value || 'multi').trim().toLowerCase() === 'single' ? 'single' : 'multi'
}

function cleanProviderName(value: unknown): string {
  return String(value ?? '').trim().slice(0, 120) || '卧龙AI'
}

function cleanBaseUrl(value: unknown, required: boolean): string {
  const base = normalizeBaseUrl(String(value ?? ''))
  if ((required || base) && !base.startsWith('http://') && !base.startsWith('https://')) {
    throw new Error('供应商地址必须以 http:// 或 https:// 开头')
  }
  return base
}

export function maskSecret(value: string): string {
  const text = String(value || '')
  if (!text) return ''
  if (text.length <= 8) return '****'
  return `${text.slice(0, 4)}****${text.slice(-4)}`
}

function normalizedRelayUrl(value: string): string {
  const text = String(value || '').trim().replace(/\/+$/, '')
  if (!text) return ''
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'https:' || !parsed.hostname) return ''
    const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : ''
    return `https://${parsed.hostname.toLowerCase()}${port}`
  } catch {
    return ''
  }
}

export function isDefaultRelay(providerType: string, baseUrl: string): boolean {
  return String(providerType || '').trim().toLowerCase() === 'newapi'
    && DEFAULT_RELAY_URLS.has(normalizedRelayUrl(baseUrl))
}

export function capabilitiesForType(providerType: string): Record<string, boolean | string> {
  return { ...PROVIDER_CAPABILITIES[cleanProviderType(providerType)] }
}

function publicProvider(provider: StoredProvider, activeId: string): ProviderProfile {
  const providerType = cleanProviderType(provider.provider_type)
  const baseUrl = String(provider.base_url || '')
  return {
    id: provider.id,
    provider_name: provider.provider_name || '卧龙AI',
    provider_type: providerType,
    base_url: baseUrl,
    default_relay: isDefaultRelay(providerType, baseUrl),
    has_api_key: Boolean(provider.api_key),
    api_key_masked: maskSecret(provider.api_key),
    model_ids: [...(provider.model_ids || [])],
    ref_mode: cleanRefMode(provider.ref_mode),
    capabilities: capabilitiesForType(providerType),
    updated_at: provider.updated_at || '',
    active: provider.id === activeId,
  }
}

export function listProviderProfiles(): ProviderProfilesResult {
  const state = loadState()
  return {
    active_provider_id: state.active_provider_id,
    providers: state.providers.map((item) => publicProvider(item, state.active_provider_id)),
  }
}

export function getActiveProvider(): StoredProvider | null {
  const state = loadState()
  return state.providers.find((item) => item.id === state.active_provider_id) || null
}

export function getProviderById(providerId: string): StoredProvider | null {
  return loadState().providers.find((item) => item.id === providerId) || null
}

function mutationResult(provider?: StoredProvider): ProviderMutationResult {
  const state = loadState()
  return {
    ok: true,
    provider: provider ? publicProvider(provider, state.active_provider_id) : undefined,
    active_provider_id: state.active_provider_id,
    providers: state.providers.map((item) => publicProvider(item, state.active_provider_id)),
    settings: getRelaySettings(),
  }
}

export function getRelaySettings(): RelaySettings {
  const active = getActiveProvider()
  if (!active) {
    return {
      id: '',
      active_provider_id: '',
      base_url: '',
      has_api_key: false,
      api_key_masked: '',
      model_ids: [],
      ref_mode: 'multi',
      provider_name: '',
      provider_type: 'newapi',
      capabilities: capabilitiesForType('newapi'),
      updated_at: '',
      source: 'mobile',
    }
  }
  const providerType = cleanProviderType(active.provider_type)
  return {
    id: active.id,
    active_provider_id: active.id,
    base_url: active.base_url,
    has_api_key: Boolean(active.api_key),
    api_key_masked: maskSecret(active.api_key),
    model_ids: [...(active.model_ids || [])],
    ref_mode: cleanRefMode(active.ref_mode),
    provider_name: active.provider_name,
    provider_type: providerType,
    capabilities: capabilitiesForType(providerType),
    updated_at: active.updated_at || '',
    source: 'mobile',
  }
}

export function createProvider(input: ProviderPayload & { activate?: boolean }): ProviderMutationResult {
  const state = loadState()
  const provider: StoredProvider = {
    id: newProviderId(),
    provider_name: cleanProviderName(input.provider_name),
    provider_type: cleanProviderType(input.provider_type),
    base_url: cleanBaseUrl(input.base_url, true),
    api_key: String(input.api_key || '').trim(),
    model_ids: cleanModelIds(input.model_ids),
    ref_mode: cleanRefMode(input.ref_mode),
    updated_at: new Date().toISOString(),
  }
  state.providers.push(provider)
  if (input.activate !== false || !state.active_provider_id) {
    state.active_provider_id = provider.id
  }
  saveState(state)
  return mutationResult(provider)
}

export function updateProvider(providerId: string, patch: Partial<ProviderPayload>): ProviderMutationResult {
  const state = loadState()
  const provider = state.providers.find((item) => item.id === providerId)
  if (!provider) throw new Error('供应商不存在')
  if (patch.base_url !== undefined) provider.base_url = cleanBaseUrl(patch.base_url, true)
  if (patch.clear_api_key) {
    // 退出登录：只清掉 Key，供应商地址和已选模型保留。
    provider.api_key = ''
  } else if (patch.api_key !== undefined) {
    const key = String(patch.api_key || '').trim()
    // 留空表示沿用已保存的 Key；带 * 的脱敏占位同样不覆盖。
    if (key && !key.includes('*')) provider.api_key = key
  }
  if (patch.model_ids !== undefined) provider.model_ids = cleanModelIds(patch.model_ids)
  if (patch.ref_mode !== undefined) provider.ref_mode = cleanRefMode(patch.ref_mode)
  if (patch.provider_name !== undefined) provider.provider_name = cleanProviderName(patch.provider_name)
  if (patch.provider_type !== undefined) provider.provider_type = cleanProviderType(patch.provider_type)
  provider.updated_at = new Date().toISOString()
  saveState(state)
  return mutationResult(provider)
}

export function deleteProvider(providerId: string): ProviderMutationResult {
  const state = loadState()
  const remaining = state.providers.filter((item) => item.id !== providerId)
  if (remaining.length === state.providers.length) throw new Error('供应商不存在')
  state.providers = remaining
  if (state.active_provider_id === providerId) {
    state.active_provider_id = remaining[0]?.id || ''
  }
  saveState(state)
  return mutationResult()
}

export function activateProvider(providerId: string): ProviderMutationResult {
  const state = loadState()
  const provider = state.providers.find((item) => item.id === providerId)
  if (!provider) throw new Error('供应商不存在')
  state.active_provider_id = providerId
  saveState(state)
  return mutationResult(provider)
}

export function saveProviderModels(providerId: string, modelIds: string[]): ProviderMutationResult {
  return updateProvider(providerId, { model_ids: modelIds })
}

export function saveRelaySettings(payload: ProviderPayload): { ok: boolean; settings: RelaySettings } {
  const active = getActiveProvider()
  if (active) {
    updateProvider(active.id, payload)
  } else {
    createProvider({ ...payload, activate: true })
  }
  return { ok: true, settings: getRelaySettings() }
}
