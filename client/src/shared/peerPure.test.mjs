import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSearchRequest,
  chatContent,
  chatUsage,
  chatUsageCostWith,
  cleanProofreadContent,
  dataErrorText,
  dateText,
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
  formatPublishTime,
  ipcErrorText,
  normalizeBaseUrl,
  nowText,
  parseDouyinInput,
  parsePublishTime,
  parseRewriteResponse,
  pickChatModel,
  pickEstimateChatModel,
  relayCallErrorText,
  relayDataError,
  shouldRunDailySync,
  toInt,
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

test('toInt truncates numbers and falls back to 0 for non-numeric input', () => {
  assert.equal(toInt('12.9'), 12)
  assert.equal(toInt(-3.7), -3)
  assert.equal(toInt('abc'), 0)
  assert.equal(toInt(Number.NaN), 0)
  assert.equal(toInt(Number.POSITIVE_INFINITY), 0)
  assert.equal(toInt(null), 0)
})

test('nowText and dateText format local time with zero padding', () => {
  const pad = (x) => String(x).padStart(2, '0')
  const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  const before = stamp(new Date())
  const now = nowText()
  const after = stamp(new Date())
  assert.ok(now === before || now === after, `${now} 不在 ${before} 到 ${after} 之间`)
  assert.equal(dateText(new Date(2026, 0, 5, 13, 4)), '2026-01-05')
})

test('formatPublishTime renders seconds as local date-time and shows a dash for zero', () => {
  assert.equal(formatPublishTime(0), '—')
  const local = new Date(2026, 11, 20, 9, 5)
  assert.equal(formatPublishTime(Math.floor(local.getTime() / 1000)), '2026-12-20 09:05')
})

test('parseDouyinInput reports unknown for input that is neither a usable link nor an id', () => {
  assert.deepEqual(parseDouyinInput('https://example.com/x'), { kind: 'unknown', videoId: '', uniqueId: '', url: 'https://example.com/x' })
  // 主机名非法时解析不出主机，但路径里的视频 ID 仍然认得。
  assert.equal(parseDouyinInput('http://[/video/7412345678901234567').kind, 'video')
})

test('parseRewriteResponse accepts a JSON array of strings and an object wrapper', () => {
  assert.deepEqual(parseRewriteResponse('["文案一", "文案二"]', 3), [
    { angle: '改写', content: '文案一' },
    { angle: '改写', content: '文案二' },
  ])
  assert.deepEqual(parseRewriteResponse('{"items":[{"title":"悬念提问","text":"这是改写后的正文"}]}'), [
    { angle: '悬念提问', content: '这是改写后的正文' },
  ])
  assert.deepEqual(parseRewriteResponse('```json\n[{"angle":"对比测评","content":"甲乙丙丁"}]\n```'), [
    { angle: '对比测评', content: '甲乙丙丁' },
  ])
})

test('parseRewriteResponse reads the angle from a prefix line or a short label', () => {
  assert.deepEqual(parseRewriteResponse('角度：痛点开场\n这是正文内容啊'), [{ angle: '痛点开场', content: '这是正文内容啊' }])
  assert.deepEqual(parseRewriteResponse('老板口吻：这是改写后的正文内容'), [{ angle: '老板口吻', content: '这是改写后的正文内容' }])
  assert.deepEqual(parseRewriteResponse('1. 第一条改写文案内容\n2、第二条改写文案内容'), [
    { angle: '改写', content: '第一条改写文案内容' },
    { angle: '改写', content: '第二条改写文案内容' },
  ])
})

test('parseRewriteResponse falls back to the whole text when nothing is structured', () => {
  assert.deepEqual(parseRewriteResponse('这是没有任何格式的一段文字'), [{ angle: '改写', content: '这是没有任何格式的一段文字' }])
  // 不足 4 个字的文本不进分段解析，整段原样返回。
  assert.deepEqual(parseRewriteResponse('短文'), [{ angle: '改写', content: '短文' }])
  assert.deepEqual(parseRewriteResponse('   '), [])
})

test('chatContent reads the first choice as a string or as an array of parts', () => {
  assert.equal(chatContent(null), '')
  assert.equal(chatContent('text'), '')
  assert.equal(chatContent({}), '')
  assert.equal(chatContent({ choices: [] }), '')
  assert.equal(chatContent({ choices: [{ message: { content: '你好' } }] }), '你好')
  assert.equal(chatContent({ choices: [{ message: { content: ['甲', { text: '乙' }, 7] } }] }), '甲乙')
  assert.equal(chatContent({ choices: [{ message: { content: 42 } }] }), '')
})

test('dataErrorText maps known codes and ignores unknown or empty ones', () => {
  assert.match(dataErrorText('data_not_found'), /未收录/)
  assert.match(dataErrorText(' insufficient_quota '), /余额不足/)
  assert.equal(dataErrorText('no_such_code'), '')
  assert.equal(dataErrorText(''), '')
})

test('estimateTokensForText counts CJK and other characters separately', () => {
  assert.equal(estimateTokensForText(''), 0)
  assert.equal(estimateTokensForText('abcd'), Math.ceil(4 * 0.35))
  assert.equal(estimateTokensForText('中文ab'), Math.ceil(2 * 0.75 + 2 * 0.35))
  assert.equal(estimateTokensForText(' '), 1)
})

test('estimateChatTokens caps output and clamps the rewrite count', () => {
  // 11 个汉字约 9 tokens。改写每条约 192 tokens（下限 160 再留 20% 余量），另加 600 推理余量。
  assert.equal(estimateChatTokens('rewrite', 9, 1).output_tokens, 192 + 600)
  assert.equal(estimateChatTokens('rewrite', 9, 2).output_tokens, 192 * 2 + 600)
  // 条数 0 按默认 3 条，超过 3 条按 3 条封顶。
  assert.equal(estimateChatTokens('rewrite', 9, 0).output_tokens, 192 * 3 + 600)
  assert.equal(estimateChatTokens('rewrite', 9, 4).output_tokens, 192 * 3 + 600)
  // 单条输出封顶 800 tokens（再留 20% 余量）：长文案改写不会无限往多估。
  assert.equal(estimateChatTokens('rewrite', 5000, 1).output_tokens, Math.ceil(800 * 1.2) + 600)
  // 校对按原文 1.2 倍估输出，下限 60。
  assert.equal(estimateChatTokens('proofread', 5000).output_tokens, 6000)
  assert.equal(estimateChatTokens('proofread', 0).output_tokens, 60)
})

test('estimates rewrite cost and pricing fallbacks', () => {
  const priced = {
    'deepseek-v4.1-flash': {
      id: 'deepseek-v4.1-flash',
      pricing: { mode: 'token', currency: 'CNY', price_1k: 0.001 },
    },
  }
  const estimate = estimateChatCost(priced, [], 'rewrite', '这是一段需要校对的文案', 2)
  // 输入 9 + 220；输出 192 × 2 + 600 = 984；合计 1213 tokens × 0.001 / 1000。
  assert.equal(estimate.input_tokens, 229)
  assert.equal(estimate.output_tokens, 984)
  assert.equal(estimate.estimated_cost, 0.0012)

  // 目录只给 amount（按 token 计费）时也能算价。
  const byAmount = estimateChatCost(
    { 'deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', pricing: { mode: 'token', amount: 0.002 } } },
    [],
    'proofread',
    '文案',
  )
  assert.equal(byAmount.price_1k, 0.002)
  assert.ok(byAmount.estimated_cost > 0)
  // 没写币种时默认人民币。
  assert.equal(byAmount.currency, 'CNY')
  // 按秒计费的模型不是 token 价，金额留空。
  const bySecond = estimateChatCost(
    { 'deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', pricing: { mode: 'second', amount: 0.5 } } },
    [],
    'proofread',
    '文案',
  )
  assert.equal(bySecond.price_1k, null)
  assert.equal(bySecond.estimated_cost, null)
})

test('formats tiny and regular chat cost amounts', () => {
  assert.equal(formatChatCostAmount(0), '¥0.0000')
  assert.equal(formatChatCostAmount(0.0099), '¥0.0099')
  assert.equal(formatChatCostAmount(0.01), '¥0.01')
  assert.equal(formatChatCostAmount(1.5), '¥1.50')
})

test('chatUsage keeps reasoning tokens and fills a missing total', () => {
  const withReasoning = chatUsage({
    usage: { prompt_tokens: 100, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 20 } },
  })
  assert.equal(withReasoning.total_tokens, 150)
  assert.equal(withReasoning.reasoning_tokens, 20)
  const plain = chatUsage({ usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 0 } })
  assert.equal(plain.total_tokens, 150)
  assert.equal('reasoning_tokens' in plain, false)
  assert.equal(chatUsage({ usage: 'bad' }), null)
})

test('builds search requests with empty keyword and string days', () => {
  const empty = buildSearchRequest('   ', { mode: 'realtime', days: '30' })
  assert.equal(empty.payload.keyword, '')
  assert.equal(empty.payload.days, 30)
  assert.equal(empty.payload.sort, 'like')
  assert.equal(buildSearchRequest('x', { mode: 'realtime', days: 'abc' }).payload.days, 0)
  assert.equal(buildSearchRequest('  ').path, '/v1/data/douyin/search')
})

test('parseRewriteResponse truncates, drops empty content and reads aliases', () => {
  const many = JSON.stringify([
    { angle: '痛点开场', content: '第一条改写内容' },
    { angle: '场景故事', content: '第二条改写内容' },
    { angle: '对比测评', content: '第三条改写内容' },
  ])
  assert.equal(parseRewriteResponse(many, 2).length, 2)
  assert.deepEqual(parseRewriteResponse('[{"angle":"痛点开场","content":"   "},{"angle":"场景故事","content":"有效内容"}]'), [
    { angle: '场景故事', content: '有效内容' },
  ])
  assert.deepEqual(parseRewriteResponse('[{"style":"对比测评","copy":"复制过来的改写正文"}]'), [
    { angle: '对比测评', content: '复制过来的改写正文' },
  ])
  // 数组前面带一段说明文字也能截出来。
  assert.deepEqual(parseRewriteResponse('好的，以下是改写结果：\n[{"angle":"痛点开场","content":"正文内容一"}]'), [
    { angle: '痛点开场', content: '正文内容一' },
  ])
})

test('parseRewriteResponse falls back to sections when the JSON is broken', () => {
  const broken = '[{"angle":"痛点开场","content":"缺了右括号"\n2. 第二条改写文案内容'
  const out = parseRewriteResponse(broken, 3)
  assert.equal(out.length, 2)
  assert.equal(out[1].content, '第二条改写文案内容')
})

test('shouldRunDailySync handles the 08:00 boundary and month rollover', () => {
  const base = { auto_sync: true, last_auto_sync_date: '' }
  assert.equal(shouldRunDailySync(base, 2, true, new Date(2026, 11, 20, 7, 59, 59)), false)
  assert.equal(shouldRunDailySync(base, 2, true, new Date(2026, 11, 20, 8, 0, 0)), true)
  // 跨月：昨天跑过、今天（新的一月）到点还要跑；今天跑过就不再跑。
  assert.equal(shouldRunDailySync({ ...base, last_auto_sync_date: '2026-11-30' }, 1, true, new Date(2026, 11, 1, 8, 0)), true)
  assert.equal(shouldRunDailySync({ ...base, last_auto_sync_date: '2026-12-01' }, 1, true, new Date(2026, 11, 1, 23, 59)), false)
  assert.equal(shouldRunDailySync({ ...base, last_auto_sync_date: '2026-12-31' }, 1, true, new Date(2027, 0, 1, 8, 0)), true)
})

test('filterAndSortWorks excludes unknown publish time, breaks ties by time and searches nickname', () => {
  const unknownTime = [makeWork({ aweme_id: 'z', create_time: 0 })]
  assert.deepEqual(filterAndSortWorks(unknownTime, { days: 7 }, nowSec), [])
  // 时间未知的作品不带时间筛选时照常显示。
  assert.equal(filterAndSortWorks(unknownTime, {}, nowSec).length, 1)
  const tie = [
    makeWork({ aweme_id: 'older', digg_count: 5, create_time: nowSec - 100 }),
    makeWork({ aweme_id: 'newer', digg_count: 5, create_time: nowSec - 50 }),
  ]
  assert.equal(filterAndSortWorks(tie, { sort: 'digg' }, nowSec)[0].aweme_id, 'newer')
  // 关键词也匹配账号昵称，不区分大小写。
  assert.equal(filterAndSortWorks(sampleWorks, { q: '同行a' }, nowSec).length, 3)
})

test('parseDouyinInput recognizes note, slides, share links, query ids and trailing punctuation', () => {
  assert.equal(parseDouyinInput('https://www.douyin.com/note/7412345678901234567').kind, 'video')
  assert.equal(parseDouyinInput('https://www.douyin.com/slides/7412345678901234567').videoId, '7412345678901234567')
  const share = parseDouyinInput('https://www.iesdouyin.com/share/video/7412345678901234567/?region=CN')
  assert.equal(share.kind, 'video')
  assert.equal(share.videoId, '7412345678901234567')
  assert.equal(parseDouyinInput('https://www.douyin.com/discover?aweme_id=7412345678901234567').videoId, '7412345678901234567')
  assert.equal(parseDouyinInput('https://www.douyin.com/discover?vid=7412345678901234567').videoId, '7412345678901234567')
  const punctuated = parseDouyinInput('看这个 https://www.douyin.com/video/7412345678901234567，')
  assert.equal(punctuated.kind, 'video')
  assert.equal(punctuated.url, 'https://www.douyin.com/video/7412345678901234567')
  assert.equal(parseDouyinInput('(https://www.douyin.com/video/7412345678901234567).').kind, 'video')
})

test('parseDouyinInput enforces unique id and platform uid length bounds', () => {
  assert.equal(parseDouyinInput('a').kind, 'unknown')
  assert.equal(parseDouyinInput('ab').kind, 'unique_id')
  assert.equal(parseDouyinInput('a'.repeat(40)).kind, 'unique_id')
  assert.equal(parseDouyinInput('a'.repeat(41)).kind, 'unknown')
  assert.equal(parseDouyinInput('1234').kind, 'unknown')
  assert.equal(parseDouyinInput('12345').kind, 'platform_uid')
  assert.equal(parseDouyinInput('1'.repeat(25)).kind, 'platform_uid')
  assert.equal(parseDouyinInput('1'.repeat(26)).kind, 'unknown')
})

test('relayDataError covers responses that only carry a status code', () => {
  assert.ok(relayDataError(500, '').includes('未扣费'))
  assert.ok(relayDataError(500, '').includes('HTTP 500'))
  assert.equal(relayDataError(403, ''), '数据接口请求失败（HTTP 403）')
})

test('ipcErrorText strips the Electron IPC prefix and relayCallErrorText maps network failures', () => {
  assert.equal(
    ipcErrorText(new Error("Error invoking remote method 'api:relayData': Error: 不允许的数据接口路径")),
    '不允许的数据接口路径',
  )
  assert.equal(ipcErrorText(new Error('普通错误')), '普通错误')
  assert.equal(ipcErrorText('字符串错误'), '字符串错误')
  assert.equal(ipcErrorText(null), '')
  assert.equal(
    ipcErrorText(new Error("Error invoking remote method 'api:relayData': TypeError: fetch failed")),
    'fetch failed',
  )
  assert.equal(
    relayCallErrorText(new Error("Error invoking remote method 'api:relayData': TypeError: fetch failed")),
    '无法连接本地服务，请确认服务已启动后重试',
  )
  assert.equal(relayCallErrorText('connect ECONNREFUSED 127.0.0.1:8765'), '无法连接本地服务，请确认服务已启动后重试')
  const backendDetail = '供应商 API Key 里含有空格、换行或中文，请在「设置 → 供应商与模型」重新保存'
  assert.equal(
    relayCallErrorText(new Error(`Error invoking remote method 'api:relayData': Error: ${backendDetail}`)),
    backendDetail,
  )
  assert.equal(relayCallErrorText(new Error('连接供应商超时，请稍后重试')), '连接供应商超时，请稍后重试')
})
