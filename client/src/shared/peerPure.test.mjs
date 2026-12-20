import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSearchRequest,
  chatUsage,
  chatUsageCostWith,
  cleanProofreadContent,
  estimateChatCost,
  estimateChatTokens,
  estimateTokensForText,
  filterAndSortWorks,
  formatChargedCents,
  formatChatCostAmount,
  formatChatCostEstimate,
  formatChatUsage,
  formatChatUsageLine,
  formatCount,
  formatDuration,
  normalizeBaseUrl,
  parseDouyinInput,
  parsePublishTime,
  parseRewriteResponse,
  pickChatModel,
  pickEstimateChatModel,
  relayDataError,
  shouldRunDailySync,
} from './peerPure.ts'

const nowSec = 1790000000

function makeWork(partial) {
  return {
    aweme_id: 'w1',
    account_id: 'a1',
    account_nickname: '同行A',
    desc_text: '',
    cover_url: '',
    video_url: '',
    duration_ms: 15000,
    create_time: nowSec - 3600,
    digg_count: 0,
    comment_count: 0,
    collect_count: 0,
    share_count: 0,
    is_image: false,
    is_new: false,
    transcript_status: 'none',
    synced_at: '',
    ...partial,
  }
}

const sampleWorks = [
  makeWork({ aweme_id: 'w1', desc_text: '团购零食测评', digg_count: 100, create_time: nowSec - 3600 }),
  makeWork({ aweme_id: 'w2', desc_text: '周末探店 vlog', digg_count: 900, create_time: nowSec - 20 * 86400 }),
  makeWork({ aweme_id: 'w3', desc_text: '零食开箱', digg_count: 500, create_time: nowSec - 3 * 86400 }),
]

test('parses Douyin links, short links, ids and rejects unknown text', () => {
  const videoLink = parseDouyinInput('7.43 复制打开抖音 https://www.douyin.com/video/7412345678901234567 看看这个')
  assert.equal(videoLink.kind, 'video')
  assert.equal(videoLink.videoId, '7412345678901234567')

  const shortLink = parseDouyinInput('复制这条链接 https://v.douyin.com/iAbCdEf/ 打开')
  assert.equal(shortLink.kind, 'short')
  assert.ok(shortLink.url.includes('v.douyin.com'))

  const modalLink = parseDouyinInput('https://www.douyin.com/discover?modal_id=7412345678901234567')
  assert.equal(modalLink.kind, 'video')
  assert.equal(modalLink.videoId, '7412345678901234567')

  const uniqueId = parseDouyinInput('@dragon_ai')
  assert.equal(uniqueId.kind, 'unique_id')
  assert.equal(uniqueId.uniqueId, 'dragon_ai')

  const pureId = parseDouyinInput('66598046050')
  assert.equal(pureId.kind, 'platform_uid')
  assert.equal(pureId.uniqueId, '66598046050')

  assert.equal(parseDouyinInput('https://www.douyin.com/user/MS4wLjABAAAA1234567890').kind, 'user')
  assert.equal(parseDouyinInput('随便说点什么').kind, 'unknown')
})

test('sorts, filters and searches the work list', () => {
  const ids = (works) => works.map((item) => item.aweme_id).join(',')
  assert.equal(ids(filterAndSortWorks(sampleWorks, { sort: 'digg' }, nowSec)), 'w2,w3,w1')
  const recent7 = filterAndSortWorks(sampleWorks, { days: 7 }, nowSec)
  assert.equal(recent7.length, 2)
  assert.ok(!recent7.some((item) => item.aweme_id === 'w2'))
  const search = filterAndSortWorks(sampleWorks, { q: '零食' }, nowSec)
  assert.equal(search.length, 2)
  assert.ok(search.every((item) => item.desc_text.includes('零食')))
  assert.equal(filterAndSortWorks(sampleWorks, { sort: 'digg', order: 'asc' }, nowSec)[0].aweme_id, 'w1')
})

test('parses rewrite responses in three formats', () => {
  const jsonRewrite = parseRewriteResponse(
    '```json\n[{"angle":"痛点开场","content":"第一条改写文案"},{"angle":"场景故事","content":"第二条改写文案"}]\n```',
    3,
  )
  assert.equal(jsonRewrite.length, 2)
  assert.equal(jsonRewrite[0].angle, '痛点开场')
  assert.equal(jsonRewrite[1].content, '第二条改写文案')

  const listRewrite = parseRewriteResponse('1. 【悬念提问】你知道吗？这个方法真的绝了\n2. 老板口吻：我做了十年生意，总结出三条经验', 3)
  assert.equal(listRewrite.length, 2)
  assert.equal(listRewrite[0].angle, '悬念提问')
  assert.equal(listRewrite[1].angle, '老板口吻')

  const plainRewrite = parseRewriteResponse('这是一段没有编号的改写文案，内容足够长。', 3)
  assert.equal(plainRewrite.length, 1)
  assert.ok(plainRewrite[0].content.includes('改写文案'))
})

test('cleans proofread output', () => {
  assert.equal(
    cleanProofreadContent('```text\n校对后的文案：大家好，今天聊聊剪辑。\n```'),
    '大家好，今天聊聊剪辑。',
  )
  assert.equal(cleanProofreadContent('“今天天气不错。”'), '今天天气不错。')
})

test('picks a chat model and excludes video models', () => {
  assert.equal(
    pickChatModel([
      { id: 'doubao-seedance-2-5', is_video: true },
      { id: 'kling-4.0', is_video: true },
      { id: 'qwen-plus' },
      { id: 'deepseek-v4.1-flash', recommended: true },
    ]),
    'deepseek-v4.1-flash',
  )
  assert.equal(pickChatModel([{ id: 'doubao-seedance-2-5', is_video: true }]), '')
})

test('estimate prefers the catalog and falls back to saved models', () => {
  const catalog = {
    'doubao-seedance-2-5': { id: 'doubao-seedance-2-5', is_video: true },
    'deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', recommended: true },
    'qwen-plus': { id: 'qwen-plus' },
  }
  assert.equal(pickEstimateChatModel(catalog, ['doubao-seedance-2-5']), 'deepseek-v4.1-flash')
  assert.equal(pickEstimateChatModel({}, ['deepseek-v4.1-flash']), 'deepseek-v4.1-flash')
})

test('token estimates only round up', () => {
  assert.equal(estimateTokensForText('你好世界'), 3)
  const estProof = estimateChatTokens('proofread', 151)
  assert.deepEqual(estProof, { input_tokens: 371, output_tokens: 182 })
  const estRewrite = estimateChatTokens('rewrite', 151, 3)
  assert.deepEqual(estRewrite, { input_tokens: 371, output_tokens: 1434 })
})

test('estimates chat cost from catalog pricing', () => {
  const priced = {
    'deepseek-v4.1-flash': {
      id: 'deepseek-v4.1-flash',
      pricing: { mode: 'token', currency: 'CNY', price_1k: 0.001, estimated: false, label: '' },
    },
  }
  const estimate = estimateChatCost(priced, [], 'proofread', '这是一段需要校对的文案')
  assert.equal(estimate.model, 'deepseek-v4.1-flash')
  assert.equal(estimate.price_1k, 0.001)
  // 11 个汉字约 9 tokens：输入 9 + 220，输出取下限 60。
  assert.equal(estimate.input_tokens, 229)
  assert.equal(estimate.output_tokens, 60)
  // 289 / 1000 * 0.001 = 0.000289，保留 4 位小数。
  assert.equal(estimate.estimated_cost, 0.0003)

  const unpriced = estimateChatCost({ 'deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash' } }, [], 'proofread', '文案')
  assert.equal(unpriced.price_1k, null)
  assert.equal(unpriced.estimated_cost, null)

  const empty = estimateChatCost({}, [], 'proofread', '文案')
  assert.equal(empty.model, '')
  assert.equal(empty.estimated_cost, null)
})

test('formats the cost estimate text', () => {
  const base = {
    model: 'deepseek-v4.1-flash', price_1k: 0.001, currency: 'CNY',
    input_tokens: 400, output_tokens: 600, estimated_cost: 0.001,
  }
  const text = formatChatCostEstimate(base)
  assert.ok(text.includes('¥0.0010'))
  assert.ok(text.includes('1000 tokens'))
  const noPrice = formatChatCostEstimate({ ...base, price_1k: null, estimated_cost: null })
  assert.ok(noPrice.includes('按 token 计费'))
  assert.equal(formatChatCostEstimate({ ...base, model: '', estimated_cost: null }), '未找到可用对话模型，请先配置供应商对话模型')
  assert.equal(formatChatCostAmount(0.001), '¥0.0010')
  assert.equal(formatChatCostAmount(0.12), '¥0.12')
})

test('reads upstream usage and formats the actual spend', () => {
  const usage = chatUsage({ usage: { prompt_tokens: 266, completion_tokens: 123, total_tokens: 389 } })
  assert.equal(usage.total_tokens, 389)
  assert.equal(chatUsage({}), null)
  assert.equal(chatUsage({ usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }), null)

  const cost = chatUsageCostWith(usage, { mode: 'token', price_1k: 0.001 })
  assert.equal(cost, 0.0004)
  assert.equal(chatUsageCostWith(usage, null), null)
  assert.equal(chatUsageCostWith(null, { mode: 'token', price_1k: 0.001 }), null)

  assert.ok(formatChatUsage(usage, cost).includes('389 tokens'))
  assert.ok(formatChatUsage(usage, cost).includes('供应商账单'))
  const line = formatChatUsageLine(usage, cost, 'deepseek-v4.1-flash')
  assert.ok(line.includes('本次实际：389 tokens'))
  assert.ok(line.includes('¥0.0004'))
  assert.ok(line.includes('供应商账单'))
  assert.equal(formatChatUsageLine(null, null, ''), '')
})

test('formats counts, durations and publish time', () => {
  assert.ok(parsePublishTime('2026-12-18 12:30:00') > 0)
  assert.equal(parsePublishTime('bad'), 0)
  assert.equal(formatCount(12345), '1.2万')
  assert.equal(formatCount(9800), '9800')
  assert.equal(formatDuration(75000), '1:15')
})

test('normalizes provider base urls', () => {
  assert.equal(normalizeBaseUrl('https://relay.test/v1/'), 'https://relay.test')
  assert.equal(normalizeBaseUrl('https://relay.test'), 'https://relay.test')
  assert.equal(normalizeBaseUrl(''), '')
})

test('maps provider data errors to readable text', () => {
  assert.ok(relayDataError(404, 'data_not_found').includes('未收录'))
  assert.ok(relayDataError(404, 'data_not_found').includes('未扣费'))
  assert.ok(relayDataError(402, 'insufficient_quota').includes('余额不足'))
  assert.ok(relayDataError(401, 'invalid_api_key').includes('API Key 无效'))
  assert.ok(relayDataError(429, 'rate_limit_exceeded').includes('稍后再试'))
  assert.ok(relayDataError(503, 'upstream_unavailable').includes('未扣费'))
  assert.ok(relayDataError(418, '').includes('HTTP 418'))
  assert.equal(formatChargedCents(10), '¥0.10')
  assert.equal(formatChargedCents(20), '¥0.20')
  assert.equal(formatChargedCents(0), '')
})

test('builds hot-search requests and clamps realtime params', () => {
  const cacheReq = buildSearchRequest(' 爆款文案 ')
  assert.equal(cacheReq.path, '/v1/data/douyin/search')
  assert.equal(cacheReq.payload.keyword, '爆款文案')
  assert.ok(!('sort' in cacheReq.payload))

  const rtReq = buildSearchRequest('爆款文案', { mode: 'realtime', sort: 'like', days: 7 })
  assert.equal(rtReq.path, '/v1/data/douyin/search/realtime')
  assert.equal(rtReq.payload.sort, 'like')
  assert.equal(rtReq.payload.days, 7)

  const rtBad = buildSearchRequest('零食', { mode: 'realtime', sort: 'hot', days: 15 })
  assert.equal(rtBad.payload.sort, 'like')
  assert.equal(rtBad.payload.days, 0)

  const rtGeneral = buildSearchRequest('零食', { mode: 'realtime', sort: 'general', days: 30 })
  assert.equal(rtGeneral.payload.sort, 'general')
  assert.equal(rtGeneral.payload.days, 30)
})

test('decides whether the daily 08:00 sync should run', () => {
  const base = { auto_sync: true, last_auto_sync_date: '' }
  const at8 = new Date(2026, 11, 20, 8, 0, 0)
  const at7 = new Date(2026, 11, 20, 7, 59, 0)
  assert.equal(shouldRunDailySync({ ...base, auto_sync: false }, 2, true, at8), false)
  assert.equal(shouldRunDailySync(base, 2, false, at8), false)
  assert.equal(shouldRunDailySync(base, 0, true, at8), false)
  assert.equal(shouldRunDailySync(base, 2, true, at7), false)
  assert.equal(shouldRunDailySync(base, 2, true, at8), true)
  assert.equal(shouldRunDailySync({ ...base, last_auto_sync_date: '2026-12-20' }, 2, true, at8), false)
  assert.equal(shouldRunDailySync({ ...base, last_auto_sync_date: '2026-12-19' }, 2, true, at8), true)
})
