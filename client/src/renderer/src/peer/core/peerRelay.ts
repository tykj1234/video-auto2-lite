// 供应商访问层（电脑版）：数据接口和对话模型都经本地后端转发，API Key 不进渲染层。
// 短链跳转在主进程完成；费用按后端目录缓存的单价估算。
import { ensurePeerEnv, getActiveProvider, isRelayReady, loadPeerEnv, modelsForBase, pricingForModel } from '../peerEnv'
import { chatUsageCostWith, estimateChatCost, normalizeBaseUrl, pickChatModel, relayDataError, type ChatModelCandidate, type ChatUsage } from '../../../../shared/peerPure'

// ---------- 供应商数据接口（经本地后端转发） ----------

const NO_PROVIDER_TEXT = '请先在「设置 → 供应商与模型」配置供应商和 API Key（数据接口与 AI 改写共用同一个供应商 Key）'

/** 经本地后端转发到供应商；上游报错时后端原样带回状态码，这里沿用错误文案映射。 */
export async function relayDataPost(path: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensurePeerEnv()
  if (!isRelayReady()) throw new Error(NO_PROVIDER_TEXT)
  let response: { status: number; body: unknown }
  try {
    response = await window.video2Peer.relayData(path, payload)
  } catch (error) {
    throw new Error(`供应商连接失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const raw = response.body
  if (raw === null || raw === undefined) {
    if (response.status >= 400) throw new Error(`供应商返回异常（HTTP ${response.status}）`)
    throw new Error('供应商返回了非 JSON 内容')
  }
  const parsed: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  if (response.status >= 400 || (parsed.error && typeof parsed.error === 'object')) {
    const err = (parsed.error && typeof parsed.error === 'object' ? parsed.error : {}) as Record<string, unknown>
    const code = String(err.code || parsed.code || '').trim()
    throw new Error(relayDataError(response.status, code))
  }
  return parsed
}

/** 短链在主进程跟随跳转；失败时原样返回，由调用方走链接兜底。 */
export async function followShortLink(url: string): Promise<string> {
  try {
    const result = await window.video2Peer.followLink(url)
    return String(result?.finalUrl || '') || url
  } catch {
    return url
  }
}

function chatCandidates(): ChatModelCandidate[] {
  const base = normalizeBaseUrl(getActiveProvider()?.base_url || '')
  return Object.values(modelsForBase(base))
    .filter((item) => item && item.id)
    .map((item) => ({
      id: String(item.id),
      is_video: Boolean(item.is_video),
      recommended: Boolean(item.recommended),
      recommend_rank: item.recommend_rank ?? null,
    }))
}

/** 从目录里挑对话模型；目录里没有对话模型时向上游刷新一次再找，最后回退供应商已保存的模型。 */
export async function resolveChatModel(fallbackIds: string[]): Promise<string> {
  let picked = pickChatModel(chatCandidates())
  if (!picked) {
    try {
      await window.video2.api.refreshModels()
      await loadPeerEnv()
    } catch {
      // 刷新失败就用已保存的模型兜底。
    }
    picked = pickChatModel(chatCandidates())
  }
  return picked || pickChatModel((fallbackIds || []).map((id) => ({ id })))
}

export async function chatCompletions(body: Record<string, unknown>, label: string): Promise<unknown> {
  await ensurePeerEnv()
  if (!isRelayReady()) throw new Error('请先在「设置 → 供应商与模型」配置供应商和 API Key')
  let response: { status: number; body: unknown }
  try {
    response = await window.video2Peer.relayChat(body)
  } catch (error) {
    throw new Error(`${label}请求失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error('供应商 API Key 无效或未授权，请检查「设置 → 供应商与模型」')
  }
  if (response.status >= 400) {
    const raw = response.body
    const payload = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    const err = payload?.error
    const detail = payload
      ? String(
          (err && typeof err === 'object' ? (err as Record<string, unknown>).message : '') ||
            payload.message ||
            JSON.stringify(raw).slice(0, 200),
        )
      : `HTTP ${response.status}`
    throw new Error(`${label}失败（HTTP ${response.status}）：${detail}`)
  }
  if (!response.body || typeof response.body !== 'object') throw new Error('供应商返回的不是合法 JSON')
  return response.body
}

/** 估算 AI 校对/改写费用（按当前供应商的对话模型与目录单价，往多估，实际以供应商账单为准）。 */
export function estimatePeerChatCost(mode: 'proofread' | 'rewrite', text: string, count = 3) {
  const provider = getActiveProvider()
  const base = normalizeBaseUrl(provider?.base_url || '')
  return estimateChatCost(modelsForBase(base), provider?.model_ids || [], mode, text, count)
}

/** 按目录单价把上游返回的真实 tokens 折算成金额。 */
export function chatUsageCost(usage: ChatUsage | null, model: string, base = ''): number | null {
  if (!usage) return null
  return chatUsageCostWith(usage, model ? pricingForModel(model, base) : null)
}
