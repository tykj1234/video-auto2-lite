// AI 校对 / 改写：走当前启用供应商的对话模型。
import { dbGet, dbPut } from '../db'
import { ensurePeerEnv, getActiveProvider } from '../peerEnv'
import { newId } from './peerId'
import { NO_PROVIDER_TEXT, chatCompletions, resolveChatModel, chatUsageCost } from './peerRelay'
import type { PeerRewrite, PeerTranscript, PeerWork } from '../../../../shared/peerTypes'
import { chatUsage, chatContent, cleanProofreadContent, normalizeBaseUrl, nowText, parseRewriteResponse, type ChatUsage } from '../../../../shared/peerPure'

const REWRITE_ANGLES = ['痛点开场', '场景故事', '对比测评', '悬念提问', '数据实锤', '老板口吻']
// 后端单条对话内容上限 2 万字，提示词本身还要占几百字，这里留出余量。
const MAX_SOURCE_CHARS = 15000

function checkSourceLength(source: string): void {
  if (source.length > MAX_SOURCE_CHARS) {
    throw new Error(`文案太长（${source.length} 字），请控制在 ${MAX_SOURCE_CHARS} 字以内，或分段后再试`)
  }
}

/** 用当前供应商对话模型校对语音识别文案（修同音字/错别字/标点，不改写风格、不扩写）。 */
export async function proofreadPeerText(text: string): Promise<{ text: string; model: string; usage: ChatUsage | null; cost: number | null }> {
  const source = String(text || '').trim()
  if (!source) throw new Error('请先提取或填写文案，再点 AI 校对')
  checkSourceLength(source)
  await ensurePeerEnv()
  const provider = getActiveProvider()
  if (!provider || !provider.has_key) {
    throw new Error(NO_PROVIDER_TEXT)
  }
  const base = normalizeBaseUrl(provider.base_url)
  const model = await resolveChatModel(provider.model_ids || [])
  if (!model) {
    throw new Error('当前供应商没有可用的对话模型，请在「设置 → 供应商与模型」勾选对话模型（如 deepseek / qwen / gpt）')
  }
  const system = [
    '你是短视频口播文案校对助手。',
    '用户给的是语音识别得到的口播文案，可能存在同音字、错别字、漏字、重复词和标点缺失。',
    '请在尽量保留原意、原句式和口语风格的前提下修正：1) 同音字和错别字；2) 补齐标点与断句；3) 去掉无意义的重复语气词（如嗯嗯、啊啊）；4) 不要扩写、不要改成书面语、不要添加原文没有的信息。',
    '只输出校对后的纯文本，不要输出解释、编号或 Markdown 代码块。',
  ].join('\n')
  const user = `需要校对的文案：\n${source}`

  const payload = await chatCompletions(
    {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.2,
      stream: false,
    },
    'AI 校对',
  )
  const corrected = cleanProofreadContent(chatContent(payload))
  if (!corrected) throw new Error('AI 未返回校对内容，请重试')
  const usage = chatUsage(payload)
  return { text: corrected, model, usage, cost: chatUsageCost(usage, model, base) }
}

export async function rewritePeerWork(
  awemeId: string,
  options: { count?: number } = {},
): Promise<{ items: PeerRewrite[]; model: string; usage: ChatUsage | null; cost: number | null }> {
  const count = Math.max(1, Math.min(3, Math.trunc(Number(options.count) || 3)))
  const work = await dbGet<PeerWork>('peer_works', awemeId)
  if (!work) throw new Error('作品不存在或已被删除')
  const transcript = await dbGet<PeerTranscript>('peer_transcripts', awemeId)
  const sourceText = String(transcript?.corrected_text || work.desc_text || '').trim()
  if (!sourceText) throw new Error('请先提取或填写文案，再点 AI 改写')
  checkSourceLength(sourceText)

  await ensurePeerEnv()
  const provider = getActiveProvider()
  if (!provider || !provider.has_key) {
    throw new Error(NO_PROVIDER_TEXT)
  }
  const base = normalizeBaseUrl(provider.base_url)
  const model = await resolveChatModel(provider.model_ids || [])
  if (!model) {
    throw new Error('当前供应商没有可用的对话模型，请在「设置 → 供应商与模型」勾选对话模型（如 deepseek / qwen / gpt）')
  }

  const system = [
    '你是短视频爆款文案改写专家。',
    `请基于给定原文案生成 ${count} 条改写版本：保留核心信息与卖点，口语化、有开头钩子、节奏紧凑，每条 80-300 字。`,
    `每条使用不同角度，可从这些角度里选：${REWRITE_ANGLES.join('、')}。`,
    '必须严格输出 JSON 数组，格式：[{"angle":"角度","content":"文案"}]，不要输出任何解释或 Markdown 代码块。',
  ].join('\n')
  const user = `原文案：\n${sourceText}\n\n请生成 ${count} 条改写。`

  const payload = await chatCompletions(
    {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.85,
      stream: false,
    },
    'AI 改写',
  )
  const parsed = parseRewriteResponse(chatContent(payload), count)
  if (!parsed.length) throw new Error('AI 未返回改写内容，请重试')

  const createdAt = nowText()
  const items: PeerRewrite[] = []
  for (const entry of parsed) {
    const rewrite: PeerRewrite = {
      id: newId('rw'),
      aweme_id: awemeId,
      angle: entry.angle || '改写',
      content: entry.content,
      created_at: createdAt,
    }
    await dbPut('peer_rewrites', rewrite)
    items.push(rewrite)
  }
  const usage = chatUsage(payload)
  return { items, model, usage, cost: chatUsageCost(usage, model, base) }
}
