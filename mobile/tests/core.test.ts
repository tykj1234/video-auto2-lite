// 核心迁移逻辑单测（对照 server/tests 与桌面端行为），用 esbuild 打包后由 node 执行。
import {
  buildSeedancePrompt,
  refInject,
  toSeedancePrompt,
  SUBTITLE_GUARD,
} from '../src/core/prompt'
import { probeAudioSeconds, probeVideoSeconds } from '../src/core/uploads'
import { costFromPricing, pricingFor } from '../src/core/pricing'
import { DEFAULT_MODEL, isVideoModel, specFor, uiModels } from '../src/core/models'
import { clampResolution, sizeFor, arkBindRefs } from '../src/core/generator'
import {
  buildSearchRequest,
  filterAndSortWorks,
  formatChargedCents,
  formatCount,
  formatDuration,
  parseDouyinInput,
  parsePublishTime,
  parseRewriteResponse,
  cleanProofreadContent,
  chatUsage,
  estimateChatTokens,
  estimateTokensForText,
  formatChatCostAmount,
  formatChatCostEstimate,
  formatChatUsage,
  formatChatUsageLine,
  pickChatModel,
  pickEstimateChatModel,
  relayDataError,
  shouldRunDailySync,
  type PeerSettings,
  type PeerWork,
} from '../src/core/peer'
import {
  appendWorkDesc,
  formatBytes,
  localErrorHint,
  localProgressText,
  localResultSummary,
} from '../src/core/localTranscribe'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}:`, detail ?? '')
  }
}

// ---------- 提示词构造 ----------
const fallback = toSeedancePrompt('第一句旁白。第二句旁白。', { duration: 10, aspect: '9:16' })
check('fallback 两镜分镜', fallback.includes('镜头1：') && fallback.includes('{第一句旁白。}') && fallback.includes('{第二句旁白。}'), fallback)
check('fallback 字幕约束', fallback.includes(SUBTITLE_GUARD), fallback)

const idempotent = toSeedancePrompt('图片1中的人物挥手。', { refImages: [{ category: 'character', note: '红衣女孩' }] })
check('已含引用标记时保持原文', idempotent.startsWith('图片1中的人物挥手。') && idempotent.includes(SUBTITLE_GUARD), idempotent)

const shot = buildSeedancePrompt(
  '将 图片1 中的穿红衣服的女孩定义为 <主体1>，参考图片1中的<主体1>，贯穿全片保持一致，\n镜头1：<主体1> 站在门口挥手。{你好呀}',
  { refImages: [{ category: 'character', note: '穿红衣服的女孩' }], refVideos: [{ category: '动作' }] },
)
check('分镜脚本保留并追加约束', shot.includes('镜头1：<主体1> 站在门口挥手。{你好呀}') && shot.includes(SUBTITLE_GUARD), shot)
check('参考视频注入', shot.includes('参考 <视频1> 中的动作，生成。'), shot)
check('无参考视频时清理旧引用', !refInject('镜头1：画面。{台词}\n参考 <视频1> 中的动作，生成。', []).includes('参考 <视频1>'))
check('未知类别回退运镜', refInject('镜头1：画面。{台词}', [{ category: 'other' }]).includes('参考 <视频1> 中的运镜，生成。'))
check(
  '角色标签归一为 <主体N>',
  toSeedancePrompt('镜头1：<商品1> 出现。{台词}', { refImages: [{ category: 'product', note: '白色包装盒' }] }).includes('<主体1>'),
)
check(
  '缺失主体绑定自动补齐',
  toSeedancePrompt('镜头1：<主体1> 缓慢抬头。{今天天气真好}', { refImages: [{ category: 'character', note: '长发女孩' }] })
    .includes('将 图片1 中的长发女孩定义为 <主体1>'),
)
const sceneOnly = toSeedancePrompt('镜头1：镜头扫过货架。{零食很便宜}', { refImages: [{ category: 'scene', note: '便利店货架' }] })
check('纯场景图用场景参考', sceneOnly.includes('场景参考：图片1') && !sceneOnly.includes('定义为 <主体1>'), sceneOnly)

// ---------- 音频 / 视频时长纯解析 ----------
function makeWav(seconds: number, sampleRate = 8000): Uint8Array {
  const dataBytes = Math.round(seconds * sampleRate)
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i)
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)
  return bytes
}
check('WAV 时长 1.5s', Math.abs(probeAudioSeconds(makeWav(1.5)) - 1.5) < 0.001)

function makeMp3(size: number, withId3: boolean): Uint8Array {
  const prefix = withId3 ? 10 : 0
  const bytes = new Uint8Array(prefix + size)
  if (withId3) bytes.set([0x49, 0x44, 0x33, 0x03], 0)
  bytes[prefix] = 0xff
  bytes[prefix + 1] = 0xfb
  bytes[prefix + 2] = 0x90
  return bytes
}
check('MP3 时长 8s', Math.abs(probeAudioSeconds(makeMp3(128000, false)) - 8) < 0.01)
check('MP3 带 ID3 时长 8s', Math.abs(probeAudioSeconds(makeMp3(128000, true)) - 8) < 0.01)
check('非法音频返回 0', probeAudioSeconds(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])) === 0)

function makeMp4(seconds: number): Uint8Array {
  const ftyp = [0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]
  const mvhdBody = new Uint8Array(100)
  const view = new DataView(mvhdBody.buffer)
  view.setUint32(12, 1000, false) // timescale
  view.setUint32(16, seconds * 1000, false) // duration
  const mvhdSize = 8 + mvhdBody.length
  const moovSize = 8 + mvhdSize
  const out = new Uint8Array(ftyp.length + moovSize)
  out.set(ftyp, 0)
  const dv = new DataView(out.buffer)
  let pos = ftyp.length
  dv.setUint32(pos, moovSize, false)
  out.set([0x6d, 0x6f, 0x6f, 0x76], pos + 4) // moov
  pos += 8
  dv.setUint32(pos, mvhdSize, false)
  out.set([0x6d, 0x76, 0x68, 0x64], pos + 4) // mvhd
  pos += 8
  out.set(mvhdBody, pos)
  return out
}
check('MP4 时长 5s', Math.abs(probeVideoSeconds(makeMp4(5)) - 5) < 0.001)

// ---------- 计费估算 ----------
const perSecond = pricingFor('m-seedance-2.0-m3', '720p', 5)
check('按秒计价标签', Boolean(perSecond && perSecond.mode === 'per_second' && perSecond.amount === 0.28 && perSecond.estimate === 1.4), perSecond)
check('按秒结算 5s = 1.4', costFromPricing(perSecond!, '720p', 5, 0, 5) === 1.4)
const perRequest = pricingFor('m-T1-seedance-2.5-720')
check('按次计价 3 元', Boolean(perRequest && perRequest.mode === 'per_request' && costFromPricing(perRequest!, '720p', 5) === 3), perRequest)
const tokenPricing = pricingFor('doubao-seedance-2-0-mini')
check('按 Token 估算 5s = 0.8', Boolean(tokenPricing && tokenPricing.estimate_5s === 0.8 && costFromPricing(tokenPricing!, '720p', 5) === 0.8), tokenPricing)

// ---------- 模型与协议工具 ----------
check('默认模型可用', Boolean(DEFAULT_MODEL) && isVideoModel(DEFAULT_MODEL))
check('Seedance 2.0 mini 走 ark_content', specFor('doubao-seedance-2-0-mini').param_style === 'ark_content', specFor('doubao-seedance-2-0-mini'))
check('清晰度兜底 720p', clampResolution('1080p', ['720p', '480p']) === '720p')
check('旧 720p 档位映射到 768p', clampResolution('720p', ['480p', '768p', '1088p', '1440p']) === '768p')
const h3Model = uiModels(['m-minimax-h3-high'], {
  'm-minimax-h3-high': {
    pricing: { mode: 'per_second', by_resolution: { '1088p': 0.08, '1440p': 0.09, '480p': 0.06, '768p': 0.07 } },
    capabilities: { resolutions: ['480p', '720p', '1088p', '1440p'] },
  },
})
check(
  'H3 分辨率按同档去重为 4 档',
  JSON.stringify(h3Model[0]?.resolutions) === JSON.stringify(['480p', '768p', '1088p', '1440p']),
  h3Model[0]?.resolutions,
)
check('9:16 720p 尺寸', JSON.stringify(sizeFor('9:16', '720p')) === JSON.stringify([720, 1280]))
check('ark 引用绑定 @图片1', arkBindRefs('图片1 中的人物') === '@图片1 中的人物')

// ---------- 同行监控：链接解析 / 排序筛选 / 改写结果解析 / 对话模型选择 ----------
const videoLink = parseDouyinInput('7.43 复制打开抖音 https://www.douyin.com/video/7412345678901234567 看看这个')
check('解析视频链接', videoLink.kind === 'video' && videoLink.videoId === '7412345678901234567', videoLink)
const shortLink = parseDouyinInput('复制这条链接 https://v.douyin.com/iAbCdEf/ 打开')
check('识别抖音短链', shortLink.kind === 'short' && shortLink.url.includes('v.douyin.com'), shortLink)
const modalLink = parseDouyinInput('https://www.douyin.com/discover?modal_id=7412345678901234567')
check('解析 modal_id', modalLink.kind === 'video' && modalLink.videoId === '7412345678901234567', modalLink)
const uniqueId = parseDouyinInput('@dragon_ai')
check('解析抖音号（不带@）', uniqueId.kind === 'unique_id' && uniqueId.uniqueId === 'dragon_ai', uniqueId)
const pureId = parseDouyinInput('66598046050')
check('纯数字当平台用户ID', pureId.kind === 'platform_uid' && pureId.uniqueId === '66598046050', pureId)
const userLink = parseDouyinInput('https://www.douyin.com/user/MS4wLjABAAAA1234567890')
check('识别主页链接', userLink.kind === 'user', userLink)
check('无法识别输入', parseDouyinInput('随便说点什么').kind === 'unknown')

const nowSec = 1790000000
function makeWork(partial: Partial<PeerWork>): PeerWork {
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
const byDigg = filterAndSortWorks(sampleWorks, { sort: 'digg' }, nowSec)
check('按点赞排序', byDigg.map((w) => w.aweme_id).join(',') === 'w2,w3,w1', byDigg.map((w) => w.aweme_id))
const recent7 = filterAndSortWorks(sampleWorks, { days: 7 }, nowSec)
check('近7天筛选', recent7.length === 2 && !recent7.some((w) => w.aweme_id === 'w2'), recent7.map((w) => w.aweme_id))
const search = filterAndSortWorks(sampleWorks, { q: '零食' }, nowSec)
check('文案搜索', search.length === 2 && search.every((w) => w.desc_text.includes('零食')), search.map((w) => w.aweme_id))
const asc = filterAndSortWorks(sampleWorks, { sort: 'digg', order: 'asc' }, nowSec)
check('升序排序', asc[0].aweme_id === 'w1', asc.map((w) => w.aweme_id))

const jsonRewrite = parseRewriteResponse(
  '```json\n[{"angle":"痛点开场","content":"第一条改写文案"},{"angle":"场景故事","content":"第二条改写文案"}]\n```',
  3,
)
check('解析 JSON 改写结果', jsonRewrite.length === 2 && jsonRewrite[0].angle === '痛点开场' && jsonRewrite[1].content === '第二条改写文案', jsonRewrite)
const listRewrite = parseRewriteResponse('1. 【悬念提问】你知道吗？这个方法真的绝了\n2. 老板口吻：我做了十年生意，总结出三条经验', 3)
check('解析编号列表改写结果', listRewrite.length === 2 && listRewrite[0].angle === '悬念提问' && listRewrite[1].angle === '老板口吻', listRewrite)
const plainRewrite = parseRewriteResponse('这是一段没有编号的改写文案，内容足够长。', 3)
check('整段兜底改写结果', plainRewrite.length === 1 && plainRewrite[0].content.includes('改写文案'), plainRewrite)

check('AI 校对：去掉代码块与前缀', cleanProofreadContent('```text\n校对后的文案：大家好，今天聊聊剪辑。\n```') === '大家好，今天聊聊剪辑。')
check('AI 校对：去掉包裹引号', cleanProofreadContent('“今天天气不错。”') === '今天天气不错。')
check('token 估算：中文按字折算', estimateTokensForText('你好世界') === 3)
check(
  'AI 费用预估文案',
  formatChatCostEstimate({
    model: 'deepseek-v4.1-flash', price_1k: 0.001, currency: 'CNY',
    input_tokens: 400, output_tokens: 600, estimated_cost: 0.001,
  }).includes('¥0.0010') && formatChatCostEstimate({
    model: 'deepseek-v4.1-flash', price_1k: 0.001, currency: 'CNY',
    input_tokens: 400, output_tokens: 600, estimated_cost: 0.001,
  }).includes('1000 tokens'),
)
check(
  'AI 费用预估：无价格时说明按 token 计费',
  formatChatCostEstimate({
    model: 'deepseek-v4.1-flash', price_1k: null, currency: 'CNY',
    input_tokens: 10, output_tokens: 10, estimated_cost: null,
  }).includes('按 token 计费'),
)

check(
  '对话模型优先选 chat 模型并排除视频模型',
  pickChatModel([
    { id: 'doubao-seedance-2-5', is_video: true },
    { id: 'kling-4.0', is_video: true },
    { id: 'qwen-plus' },
    { id: 'deepseek-v4.1-flash', recommended: true },
  ]) === 'deepseek-v4.1-flash',
)
check('无可用对话模型返回空', pickChatModel([{ id: 'doubao-seedance-2-5', is_video: true }]) === '')
check(
  '费用预估：从目录缓存挑对话模型（model_ids 只有视频模型）',
  pickEstimateChatModel(
    {
      'doubao-seedance-2-5': { id: 'doubao-seedance-2-5', is_video: true },
      'deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', recommended: true },
      'qwen-plus': { id: 'qwen-plus' },
    },
    ['doubao-seedance-2-5'],
  ) === 'deepseek-v4.1-flash',
)
check(
  '费用预估：目录为空时回退已保存模型',
  pickEstimateChatModel({}, ['deepseek-v4.1-flash']) === 'deepseek-v4.1-flash',
)
check('费用预估金额短格式', formatChatCostAmount(0.001) === '¥0.0010' && formatChatCostAmount(0.12) === '¥0.12')
const estProof = estimateChatTokens('proofread', 151)
check('token 估算往多估：校对', estProof.input_tokens === 371 && estProof.output_tokens === 182, estProof)
const estRewrite = estimateChatTokens('rewrite', 151, 3)
check('token 估算往多估：改写含推理余量', estRewrite.input_tokens === 371 && estRewrite.output_tokens === 1434, estRewrite)
const actualUsage = chatUsage({ usage: { prompt_tokens: 266, completion_tokens: 123, total_tokens: 389 } })
check(
  '上游 usage 解析与文案',
  Boolean(actualUsage) && actualUsage?.total_tokens === 389
    && formatChatUsage(actualUsage, 0.0004).includes('389 tokens')
    && formatChatUsage(actualUsage, 0.0004).includes('供应商账单'),
  actualUsage,
)
check(
  '动态说明显示本次实际 tokens 与金额',
  formatChatUsageLine(actualUsage, 0.0004, 'deepseek-v4.1-flash').includes('本次实际：389 tokens')
    && formatChatUsageLine(actualUsage, 0.0004, 'deepseek-v4.1-flash').includes('¥0.0004')
    && formatChatUsageLine(actualUsage, 0.0004, 'deepseek-v4.1-flash').includes('供应商账单')
    && formatChatUsageLine(null, null, '') === '',
  formatChatUsageLine(actualUsage, 0.0004, 'deepseek-v4.1-flash'),
)

check('发布时间解析', parsePublishTime('2026-12-18 12:30:00') > 0 && parsePublishTime('bad') === 0)
check('数量格式化', formatCount(12345) === '1.2万' && formatCount(9800) === '9800')
check('时长格式化', formatDuration(75000) === '1:15')

// ---------- 同行监控：供应商发数据接口错误映射 ----------
check('错误映射：未收录不扣费', relayDataError(404, 'data_not_found').includes('未收录') && relayDataError(404, 'data_not_found').includes('未扣费'))
check('错误映射：余额不足', relayDataError(402, 'insufficient_quota').includes('余额不足'))
check('错误映射：Key 无效', relayDataError(401, 'invalid_api_key').includes('API Key 无效'))
check('错误映射：频繁重试', relayDataError(429, 'rate_limit_exceeded').includes('稍后再试'))
check('错误映射：上游不可用不扣费', relayDataError(503, 'upstream_unavailable').includes('未扣费'))
check('错误映射：未知错误带 HTTP 状态', relayDataError(418, '').includes('HTTP 418'))
check('实扣分数格式化', formatChargedCents(10) === '¥0.10' && formatChargedCents(20) === '¥0.20' && formatChargedCents(0) === '', formatChargedCents(10))

// ---------- 同行监控：搜爆款请求组装 ----------
const cacheReq = buildSearchRequest(' 爆款文案 ')
check('搜爆款：缓存档路径与参数', cacheReq.path === '/v1/data/douyin/search' && cacheReq.payload.keyword === '爆款文案' && !('sort' in cacheReq.payload), cacheReq)
const rtReq = buildSearchRequest('爆款文案', { mode: 'realtime', sort: 'like', days: 7 })
check('搜爆款：实时档参数', rtReq.path === '/v1/data/douyin/search/realtime' && rtReq.payload.sort === 'like' && rtReq.payload.days === 7, rtReq)
const rtBad = buildSearchRequest('零食', { mode: 'realtime', sort: 'hot' as unknown as 'like', days: 15 })
check('搜爆款：实时档参数收敛', rtBad.payload.sort === 'like' && rtBad.payload.days === 0, rtBad)
const rtGeneral = buildSearchRequest('零食', { mode: 'realtime', sort: 'general', days: 30 })
check('搜爆款：实时档综合排序', rtGeneral.payload.sort === 'general' && rtGeneral.payload.days === 30, rtGeneral)

// ---------- 同行监控：每日 08:00 自动同步判断 ----------
const baseSettings: PeerSettings = { auto_sync: true, last_auto_sync_date: '' }
const at8 = new Date(2026, 11, 20, 8, 0, 0)
const at7 = new Date(2026, 11, 20, 7, 59, 0)
check('自动同步：开关关闭不跑', !shouldRunDailySync({ ...baseSettings, auto_sync: false }, 2, true, at8))
check('自动同步：供应商 Key 不可用不跑', !shouldRunDailySync(baseSettings, 2, false, at8))
check('自动同步：没有账号不跑', !shouldRunDailySync(baseSettings, 0, true, at8))
check('自动同步：8 点前不跑', !shouldRunDailySync(baseSettings, 2, true, at7))
check('自动同步：8 点后且今天没跑则跑', shouldRunDailySync(baseSettings, 2, true, at8))
check('自动同步：今天已跑过不重复跑', !shouldRunDailySync({ ...baseSettings, last_auto_sync_date: '2026-12-20' }, 2, true, at8))
check('自动同步：昨天跑过今天补跑', shouldRunDailySync({ ...baseSettings, last_auto_sync_date: '2026-12-19' }, 2, true, at8))

// ---------- 本机离线转写：进度文案与提示 ----------
check('离线模型大小格式化', formatBytes(239233841) === '228.2 MB' && formatBytes(0) === '0 MB', formatBytes(239233841))
check('离线进度：模型下载', localProgressText({ stage: 'download', file: 'model.int8.onnx', received: 119616920, total: 239233841, percent: 50 }).includes('模型 50%'))
check('离线进度：词表下载', localProgressText({ stage: 'download', file: 'tokens.txt', percent: 99 }).includes('词表 99%'))
check('离线进度：视频本机下载', localProgressText({ stage: 'downloading', received: 5242880, total: 10485760, percent: 50 }).includes('下载视频 50%'))
check('离线进度：抽音频与转写分段', localProgressText({ stage: 'extracting', percent: 30 }).includes('抽取音频 30%') && localProgressText({ stage: 'transcribing', chunk: 2, chunks: 4, percent: 50 }).includes('第 2/4 段'))
check('离线进度：加载模型与完成', localProgressText({ stage: 'transcribing', percent: 0 }).includes('加载本机语音模型') && localProgressText({ stage: 'done' }) === '完成')
const summary = localResultSummary({ text: '大家好，今天分享三个省钱技巧。', duration_ms: 3000, segments: [], elapsed_ms: 12300, video_bytes: 1024, extract_ms: 100, asr_ms: 100, model_load_ms: 50 })
check('离线转写完成提示含字数与耗时', summary.includes('15 字') && summary.includes('12.3 秒') && summary.includes('不耗供应商流量'), summary)
check('离线错误提示：未安装模型', localErrorHint('离线语音包未安装，请先在监控设置中下载（约 240MB）').includes('先下载离线语音包'))
check('离线错误提示：无音轨', localErrorHint('该作品没有可识别的音轨').includes('作品描述'))
check('离线错误提示：解析失败', localErrorHint('解析视频地址失败（抖音页面可能已更新）').includes('复制口播文案'))
check('离线错误提示：作品已删除', localErrorHint('该作品无法访问：抱歉，作品不见了').includes('已删除'))
check('离线错误提示：已取消', localErrorHint('已取消').includes('已取消'))
const descReplace = appendWorkDesc('', '口播描述')
check('带入作品描述：空文案直接填入', descReplace.action === 'replace' && descReplace.text === '口播描述', descReplace)
const descAppend = appendWorkDesc('已转写的文案', '作品描述')
check('带入作品描述：已有文案时追加不覆盖', descAppend.action === 'append' && descAppend.text === '已转写的文案\n作品描述', descAppend)
const descSkip = appendWorkDesc('开头\n作品描述', '作品描述')
check('带入作品描述：已包含时不重复追加', descSkip.action === 'skip' && descSkip.text === '开头\n作品描述', descSkip)
check('带入作品描述：无描述返回 empty', appendWorkDesc('已有文案', '  ').action === 'empty')

if (failed) {
  console.error(`\n${failed} 项失败`)
  process.exitCode = 1
} else {
  console.log('\n全部通过')
}
