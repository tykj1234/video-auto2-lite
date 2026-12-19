// 从 server/app/generators/seedance_prompt.py 迁移：Seedance 分镜提示词整理、
// 参考图主体绑定、参考视频引用注入、字幕防护约束。Lite 版无 LLM，走幂等与规则兜底路径。

export interface RefImageInfo {
  category?: string
  path?: string
  note?: string
  label?: string
  caption?: string
  prompt?: string
  struct?: {
    caption?: string
    subject?: string
    scene?: string
    objects?: unknown
    subjects?: unknown
  }
  tags_struct_json?: string
  subjects?: string[]
  _order?: number
}

export interface RefVideoInfo {
  category?: string
  path?: string
}

export const SUBJECT_CN: Record<string, string> = {
  person: '人物',
  product: '商品',
  environment: '场景',
  text: '文字',
  other: '其他',
  ai_portrait: 'AI形象',
  background: '背景',
}

const SUBJECT_FEATURE_CN: Record<string, string> = {
  person: '人物主体',
  ai_portrait: '人物形象',
  product: '产品外观',
  environment: '场景环境',
  background: '背景环境',
  text: '文字信息',
  other: '主体',
}

const CATEGORY_FEATURE_CN: Record<string, string> = {
  character: '人物主体',
  ai_portrait: '人物形象',
  product: '产品外观',
  scene: '场景环境',
  background: '背景环境',
}

const CATEGORY_CN_FEATURE_CN: Record<string, string> = {
  人物: '人物主体',
  角色: '人物主体',
  AI形象: '人物形象',
  商品: '产品外观',
  场景: '场景环境',
  背景: '背景环境',
}

export const CN2CATEGORY: Record<string, string> = {
  人物: 'character',
  角色: 'character',
  AI形象: 'ai_portrait',
  商品: 'product',
  产品: 'product',
  场景: 'scene',
  背景: 'background',
  尾帧: 'last_frame',
  续接帧: 'last_frame',
  其他: 'other',
  其它: 'other',
}

const CATEGORY_ALIAS: Record<string, string> = {
  人物: 'character',
  角色: 'character',
  character: 'character',
  商品: 'product',
  产品: 'product',
  product: 'product',
  场景: 'scene',
  scene: 'scene',
  背景: 'background',
  background: 'background',
  AI形象: 'ai_portrait',
  ai_portrait: 'ai_portrait',
  尾帧: 'last_frame',
  last_frame: 'last_frame',
}

const REF_IMAGE_ORDER = ['character', 'ai_portrait', 'product', 'scene', 'background', 'last_frame']

const CAT_CN: Record<string, string> = {
  camera: '运镜',
  motion: '运镜',
  运镜: '运镜',
  镜头: '运镜',
  action: '动作',
  动作: '动作',
  style: '风格',
  风格: '风格',
  audio: '音效',
  sound: '音效',
  音效: '音效',
  声音: '音效',
  运动: '运镜',
  摄影: '运镜',
  视角: '运镜',
  表演: '动作',
  动作节奏: '动作',
  人物动作: '动作',
  光影: '风格',
  色调: '风格',
  质感: '风格',
  氛围: '风格',
  视觉风格: '风格',
  配音: '音效',
  音乐: '音效',
  bgm: '音效',
}

const NON_OFFICIAL_CATS = new Set(['主体', '其他', '其它', 'subject', 'other', '', 'object', 'content'])
const CAT_FALLBACK = '运镜'

export function cnCat(raw: string): string {
  if (!raw || !String(raw).trim()) return CAT_FALLBACK
  const parts: string[] = []
  for (const piece of String(raw).split(',')) {
    const p = piece.trim()
    if (!p) continue
    if (NON_OFFICIAL_CATS.has(p)) {
      parts.push(CAT_FALLBACK)
      continue
    }
    parts.push(CAT_CN[p] ?? CAT_FALLBACK)
  }
  if (!parts.length) return CAT_FALLBACK
  return parts.join(',')
}

export function orderRefImages(refImages?: RefImageInfo[] | null): RefImageInfo[] {
  if (!refImages || !refImages.length) return []
  const normalized = refImages.map((item) => {
    const cat = String(item.category || '').trim()
    const en = CN2CATEGORY[cat]
    if (en && en !== cat) return { ...item, category: en }
    return item
  })
  const hasOrder = normalized.some((item) => typeof item._order === 'number' && Number.isFinite(item._order))
  if (hasOrder) {
    const key = (pair: [number, RefImageInfo]): [number, number] => {
      const [idx, item] = pair
      if (item.category === 'last_frame') return [2, 0]
      if (typeof item._order === 'number' && Number.isFinite(item._order)) return [0, item._order]
      return [1, idx]
    }
    return normalized
      .map((item, index) => [index, item] as [number, RefImageInfo])
      .sort((a, b) => {
        const ka = key(a)
        const kb = key(b)
        return ka[0] - kb[0] || ka[1] - kb[1]
      })
      .map((pair) => pair[1])
  }
  const rank = (item: RefImageInfo): number => {
    const idx = REF_IMAGE_ORDER.indexOf(String(item.category || ''))
    return idx >= 0 ? idx : REF_IMAGE_ORDER.length
  }
  return [...normalized].sort((a, b) => rank(a) - rank(b))
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function parseStruct(r: RefImageInfo): Record<string, unknown> {
  if (r.struct && typeof r.struct === 'object') return asRecord(r.struct)
  if (r.tags_struct_json) {
    try {
      return asRecord(JSON.parse(r.tags_struct_json))
    } catch {
      return {}
    }
  }
  return {}
}

function isFilelikeNote(text: string): boolean {
  const value = String(text || '')
  if (/^(微信图片|WeChat|wechat|IMG_|mmexport|Screenshot|screenshot|捕获|屏幕截图|暂无备注|无|图片生成需求)/i.test(value)) {
    return true
  }
  return /\.(png|jpe?g|webp|bmp|gif|mp4|mov)$/i.test(value)
}

function subjectLine(i: number, r: RefImageInfo): string {
  const cat = String(r.category || '').trim()
  let feat = String(r.note || '').trim()
  if (!feat && r.label) feat = String(r.label).trim()
  if (!feat || isFilelikeNote(feat)) {
    let cap = String(parseStruct(r).caption || '')
    if (!cap && r.caption) cap = String(r.caption)
    if (cap) {
      const first = cap.split(/[。；;，,]/)[0].trim()
      if (first && !isFilelikeNote(first)) feat = first.slice(0, 24)
    }
  }
  if (!feat || isFilelikeNote(feat)) {
    const subs = (Array.isArray(r.subjects) ? r.subjects : []).filter((s) => s in SUBJECT_FEATURE_CN)
    if (subs.length >= 2) {
      feat = subs.slice(0, 2).map((s) => SUBJECT_FEATURE_CN[s]).join('与')
    } else {
      feat = CATEGORY_FEATURE_CN[cat] || CATEGORY_CN_FEATURE_CN[cat] || '主体的外观与类别特征'
    }
  }
  return `将 图片${i} 中的${feat}定义为 <主体${i}>，参考图片${i}中的<主体${i}>，贯穿全片保持一致，`
}

function buildSubjectPrefix(refImages: RefImageInfo[]): string {
  if (!refImages.length) return ''
  const parts: string[] = []
  const sceneRefs: number[] = []
  refImages.forEach((r, idx) => {
    const i = idx + 1
    const cat = CATEGORY_ALIAS[String(r.category || '').trim()] || ''
    const subs = new Set((Array.isArray(r.subjects) ? r.subjects : []).map((s) => String(s || '').trim().toLowerCase()))
    if (subs.size) {
      const hasSubject = ['character', 'person', 'ai_portrait', 'product'].some((s) => subs.has(s))
      const hasEnv = ['scene', 'environment', 'background'].some((s) => subs.has(s))
      if (hasSubject) parts.push(subjectLine(i, r))
      else if (hasEnv) sceneRefs.push(i)
      return
    }
    if (cat === 'character' || cat === 'ai_portrait' || cat === 'product') parts.push(subjectLine(i, r))
    else if (cat === 'scene' || cat === 'background') sceneRefs.push(i)
  })
  if (sceneRefs.length) {
    const rf = sceneRefs.map((i) => `图片${i}`).join('、')
    parts.push(`场景参考：${rf} 中的场景布局、陈设与氛围用于画面环境，参考即可、不要求逐帧一致。`)
  }
  return `${parts.join('\n')}生成以下视频内容：`
}

const BINDING_RE = /将\s*图片\s*(\d+)\s*中的[^。{}\n]{0,80}?定义为\s*<\s*主体\s*(\d+)\s*>/g
const ROLE_TAG_RE = /<\s*(商品|产品|场景|背景|人物|模特|主角|角色|AI\s*形象)\s*(\d+)\s*>/g
const ROLE_CAT: Record<string, string> = {
  商品: 'product',
  产品: 'product',
  场景: 'scene',
  背景: 'background',
  人物: 'character',
  模特: 'character',
  主角: 'character',
  角色: 'character',
  AI形象: 'ai_portrait',
}

function normalizeRoleTags(text: string, refImages: RefImageInfo[]): string {
  if (!text || !refImages.length) return text
  const roleIdx: Record<string, number[]> = {}
  refImages.forEach((item, idx) => {
    const cat = CATEGORY_ALIAS[String(item.category || '').trim()] || ''
    if (!cat) return
    for (const [role, rcat] of Object.entries(ROLE_CAT)) {
      if (rcat !== cat) continue
      if (!roleIdx[role]) roleIdx[role] = []
      roleIdx[role].push(idx + 1)
    }
  })
  return text.replace(ROLE_TAG_RE, (whole, roleRaw: string, numRaw: string) => {
    const role = roleRaw.replace(/\s+/g, '')
    const n = Number(numRaw)
    const arr = roleIdx[role] || []
    if (n > 0 && n <= arr.length) {
      if (ROLE_CAT[role] === 'scene' || ROLE_CAT[role] === 'background') return `参考图片${arr[n - 1]}`
      return `<主体${arr[n - 1]}>`
    }
    return whole
  })
}

function ensureSubjectBindings(text: string, refImagesInput: RefImageInfo[]): string {
  if (!refImagesInput.length) return text
  const refImages = orderRefImages(refImagesInput)
  let out = normalizeRoleTags(text, refImages)
  // 清洗花括号内误写的定义句（会被 TTS 念出来）。
  out = out.replace(/\{[^{}]*\}/g, (block) => block.replace(BINDING_RE, ''))
  const visual = out.replace(/\{[^{}]*\}/g, '')
  const defined = new Set<number>()
  for (const match of visual.matchAll(BINDING_RE)) defined.add(Number(match[2]))
  const used = new Set<number>()
  for (const match of out.matchAll(/<\s*主体\s*(\d+)\s*>/g)) used.add(Number(match[1]))
  if (!used.size && !defined.size) return `${buildSubjectPrefix(refImages)}\n${out}`
  const missing = [...used].filter((n) => !defined.has(n)).sort((a, b) => a - b)
  if (!missing.length) return out
  const lines = missing
    .filter((i) => i > 0 && i <= refImages.length)
    .map((i) => subjectLine(i, refImages[i - 1]))
  if (!lines.length) return out
  const shot = /镜头\s*\d+\s*[：:]/.exec(out)
  const pos = shot ? shot.index : 0
  return `${out.slice(0, pos)}${lines.join('\n')}\n${out.slice(pos)}`
}

export function refInject(script: string, refVideos: RefVideoInfo[]): string {
  if (!script) return ''
  const noisePatterns = [/^【分镜脚本】\s*$/, /^---+$/, /^\*注：[^\n]*\*$/, /^【.*?】\s*$/]
  const cleanedLines: string[] = []
  for (const line of script.split('\n')) {
    const stripped = line.trim()
    if (!stripped) continue
    if (noisePatterns.some((pat) => pat.test(stripped))) continue
    if (/^<[^>]+>$/.test(stripped) || /^（背景：[^\n]*）$/.test(stripped)) continue
    cleanedLines.push(line)
  }
  let cleaned = cleanedLines.join('\n').trim()
  if (!refVideos || !refVideos.length) {
    cleaned = cleaned.replace(/参考\s*<视频\d+\s*(?:中的\s*)?[^。]*?\s*，?\s*生成[。.]/g, '').trim()
    return cleaned
  }
  const existingRefs: Record<number, string[]> = {}
  for (const match of cleaned.matchAll(/参考\s*<视频(\d+)>\s*(?:中的\s*)?([^\n。]*?)\s*，?\s*生成。/g)) {
    existingRefs[Number(match[1])] = match[2].trim().split(/[,，、]/)
  }
  const injectedLines: string[] = []
  refVideos.forEach((video, idx) => {
    const i = idx + 1
    const cat = cnCat(String(video.category || ''))
    const dims = cat.split(/[,，、]/).map((d) => d.trim()).filter(Boolean)
    if (!dims.length) return
    injectedLines.push(`参考 <视频${i}> 中的${cat}，生成。`)
  })
  if (!injectedLines.length) return cleaned
  if (/镜头\s*\d+\s*[：:]/.test(cleaned) && cleaned.includes('{') && cleaned.includes('}')) {
    return `${cleaned.trimEnd()}\n${injectedLines.join('\n')}`
  }
  let bracePos = cleaned.indexOf('{')
  if (bracePos < 0) bracePos = cleaned.length
  const lineStart = cleaned.lastIndexOf('\n', bracePos - 1) + 1
  return `${cleaned.slice(0, lineStart)}${injectedLines.join('\n')}\n${cleaned.slice(lineStart)}`
}

export const SUBTITLE_GUARD = '约束：画面干净、仅呈现主体与环境，keep it subtitle-free，避免任何文字、字幕或水印出现。'

export interface SeedancePromptOptions {
  duration?: number
  aspect?: string
  voice?: string | null
  refImages?: RefImageInfo[] | null
  refVideos?: RefVideoInfo[] | null
  extraPrompt?: string
}

export function toSeedancePrompt(narration: string, options: SeedancePromptOptions = {}): string {
  const raw = String(narration || '')
  if (!raw.trim()) return ''
  const text = raw.trim()
  const { duration = 10, aspect = '9:16', voice = '', refVideos = [], extraPrompt = '' } = options
  const refImages = orderRefImages(options.refImages || [])
  const videos = refVideos || []

  const hasRefMarkers = /图片\d+/.test(text) || /视频\d+/.test(text)
  const alreadyShot = /镜头\s*\d+\s*[：:]/.test(text) && text.includes('{') && text.includes('}')
  if (alreadyShot) {
    let out = videos.length ? refInject(text, videos) : text
    out = ensureSubjectBindings(out, refImages)
    const parts = [out, SUBTITLE_GUARD]
    if (extraPrompt && !out.includes(extraPrompt)) parts.push(`【人工补充】${extraPrompt}`)
    if (videos.length) {
      const vcats = videos.map((item) => item.category || '参考视频').join('、')
      parts.push(`参考视频：${vcats}（按 参考视频1..N 指代；动作/运镜参考）`)
    }
    return parts.join('\n')
  }
  if (hasRefMarkers) return `${text}\n${SUBTITLE_GUARD}`

  // 规则兜底（Lite 版无 LLM）：按句切分至多 2 镜，台词全包在 {} 里。
  const voiceText = String(voice || '').trim()
  const tail = voiceText
    ? `音色：${voiceText}；比例：${aspect}；画面不出现多余文字。`
    : `音色：按画面主体性别确定；比例：${aspect}；画面不出现多余文字。`
  const sentences = text.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean)
  let out: string
  if (sentences.length <= 1) {
    out = `镜头1：根据旁白内容生成对应画面。{${text}} ${tail}`
  } else {
    const mid = Math.floor(sentences.length / 2)
    const partA = `${sentences.slice(0, mid).map((s) => s.replace(/[。！？.!?]+$/, '')).join('。')}。`
    const partB = `${sentences.slice(mid).map((s) => s.replace(/[。！？.!?]+$/, '')).join('。')}。`
    out = `镜头1：根据前半段旁白生成对应画面。{${partA}}镜头2：画面随内容推进，保持主角与风格一致。{${partB}}${tail}`
  }
  if (refImages.length) out = `${buildSubjectPrefix(refImages)}\n${out}`
  const parts = [out, SUBTITLE_GUARD]
  if (extraPrompt) parts.push(extraPrompt)
  if (videos.length) {
    const vcats = videos.map((item) => item.category || '参考视频').join('、')
    parts.push(`参考视频：${vcats}（按 参考视频1..N 指代；动作/运镜参考）`)
  }
  return parts.join('\n')
}

// 对应 Seedance2Profile.to_prompt：已分镜脚本直接追加补充/约束，其余走 toSeedancePrompt。
export function buildSeedancePrompt(script: string, options: SeedancePromptOptions = {}): string {
  const refs = orderRefImages(options.refImages || [])
  const videos = options.refVideos || []
  const hasBraces = script.includes('{') && script.includes('}')
  const hasShot = /镜头\s*1\s*[：:]/.test(script)
  if (hasBraces && hasShot) {
    let out = script
    const extra = options.extraPrompt || ''
    if (extra && !out.includes('【人工补充】') && !out.includes(extra)) out += `\n【人工补充】${extra}`
    if (videos.length) out = refInject(out, videos)
    if (!out.includes(SUBTITLE_GUARD)) return `${out}\n${SUBTITLE_GUARD}`
    return out
  }
  return toSeedancePrompt(script, { ...options, refImages: refs })
}
