import { useEffect, useRef, useState, type DragEvent } from 'react'
import dragonIcon from './assets/dragon-icon.png'
import type {
  ClientSettings,
  GeneratorInfo,
  ModelInfo,
  ModelPricing,
  ProviderProfile,
  ReferenceImage,
  RelayBalanceResult,
  RelayModel,
  UpdateDownloadLink,
  UpdateStatus,
  VideoTask,
} from '../../shared/types'
import { matchModelQuery, normalizeModelText } from '../../shared/modelSearch'
import { durationOptionsFor, nearestDuration } from '../../shared/modelDuration'
import { planMaterialDrop, type MaterialKind } from '../../shared/materialDrop'
import { parseDraft, serializeDraft, type CreateDraft, type DraftMedia } from '../../shared/draft'
import { aliasResolution } from '../../shared/modelResolution'

// 创作页草稿常驻：存在本地，重新挂载、切页或重启都不会丢。
const CREATE_DRAFT_KEY = 'video2:create-draft:v1'
// 官方默认供应商，添加供应商时地址默认就填好，不用客户自己想。
const DEFAULT_PROVIDER_BASE_URL = 'https://122.51.215.66'

function restoredMedia(items: DraftMedia[] | undefined): ReferenceImage[] {
  return (items || []).map((item) => ({ ...item, size: item.size ?? 0 }))
}

type Tab = 'create' | 'tasks' | 'settings' | 'about' | 'rights'

// 安卓客户端：UA 为 Android，或由移动端入口（mobile/src/main.tsx）显式打标。
function isMobileClient(): boolean {
  if (/Android/i.test(navigator.userAgent)) return true
  return Boolean((window as unknown as { __wolongMobile?: boolean }).__wolongMobile)
}
/** 模型计费方式筛选：全部 / 按次 / 按秒 / 按 Token。 */
type BillingFilter = 'all' | 'per_request' | 'per_second' | 'token'
/** 常用模型快捷胶囊：点一下等于往搜索框里填对应关键词。 */
const MODEL_PRESETS: Array<{ label: string; query: string }> = [
  { label: '全部', query: '' },
  { label: 'SD 2.5', query: 'sd2.5' },
  { label: 'SD 2.0', query: 'sd2.0' },
  { label: '可灵', query: '可灵' },
  { label: '万相', query: '万相' },
  { label: 'H3', query: 'h3' },
]

const STATUS_TEXT: Record<VideoTask['status'], string> = {
  queued: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

/** 任务编号：按创建时间从早到晚固定成 1、2、3…，与列表排序无关。 */
function taskNumberMap(tasks: VideoTask[]): Record<string, number> {
  const ordered = [...tasks].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  const map: Record<string, number> = {}
  ordered.forEach((task, index) => {
    map[task.id] = index + 1
  })
  return map
}

/** 建议口播字数：按 15 秒约 110 字等比换算（5 秒约 37 字、10 秒约 73 字、30 秒约 220 字）。 */
function suggestedNarrationWords(duration: number): number {
  const seconds = Number(duration)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.round((seconds * 110) / 15)
}

/** created_at（2026-12-13 23:40:05）压成 12/13 23:40。 */
function shortTime(value?: string): string {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
  return match ? `${match[2]}/${match[3]} ${match[4]}:${match[5]}` : ''
}

const RIGHTS_SECTIONS: Array<{
  title: string
  paragraphs?: string[]
  bullets?: string[]
}> = [
  {
    title: '一、软件与平台权利归属',
    paragraphs: [
      '卧龙AI 的客户端、服务端、界面设计、页面框架、程序代码、文档、图标、预设模板及“卧龙AI”名称、标识等，其知识产权归本项目运营者或合法授权方所有。',
      '未经书面许可，任何人不得对上述软件和材料进行复制、反向工程、反编译、篡改、出租、出售或用于与本软件无关的商业用途。',
      '第三方模型、算法、SDK、供应商服务及其相关素材的权利归各自权利人所有，不属于本项目授予的范围。',
    ],
  },
  {
    title: '二、用户输入内容与生成内容权属',
    paragraphs: [
      '用户通过 卧龙AI 上传或输入的文字、图片、视频、音频样本（包括声音克隆样本）、提示词等内容（以下简称“输入内容”），其知识产权仍归用户或原权利人所有。',
      '对于通过 卧龙AI默认（我方自营服务）生成的内容，其视频、图像、音频、字幕、翻译文本等（以下简称“生成内容”），本项目及该供应商服务均不主张版权或其他财产权利，不限制用户依法对生成内容进行使用、修改、商业使用、销售、授权、展示或其他处置，也不因权属向用户额外收费。',
      '用户选择其他第三方供应商时，生成内容的权属和商用范围以该供应商的条款为准。',
      '以下情况需要用户特别注意：',
    ],
    bullets: [
      '生成内容是否构成著作权法意义上的作品、能否登记、能否排他维权，存在法律上的不确定性，本项目不作保证。',
      '生成内容可能包含与第三方作品、人物形象、商标、声音等相似的元素，用户应自行核查并承担相应风险。',
      '如底层模型服务对其生成内容另有明确限制，以该限制为准；本项目会在已知范围内向用户提示。',
      '用户选择第三方供应商时，生成内容的权属和商用范围以该供应商的条款为准；本项目无权替第三方作出额外承诺。',
    ],
  },
  {
    title: '三、用户责任声明',
    paragraphs: [
      '用户承诺输入内容和生成内容不违反法律法规，不侵犯他人的著作权、肖像权、姓名权、声音权、隐私权、名誉权、商标权等合法权益，不违反公序良俗。',
      '用户不得利用本软件制作、上传、传播违法、暴力、恐怖、淫秽、赌博、诈骗、侵犯他人权利、冒充真实人物或伪造身份的内容，以及其他违反法律法规或上游服务条款的内容。',
      '因用户输入内容或使用生成内容引发的纠纷、投诉、处罚或损失，由用户自行承担；给本项目或第三方造成损失的，用户应依法赔偿。',
    ],
  },
  {
    title: '四、基础服务授权',
    paragraphs: [
      '为向用户提供生成、预览、下载、存储和故障排查等服务，用户授予本项目全球范围内、免费、非独占的许可，允许本项目在提供服务所必需的范围内对输入内容和生成内容进行复制、传输、格式转换、生成处理、上传至用户选择的供应商及必要处理。',
      '该许可不包含将用户的私有内容用于公开展示，或用于与本软件服务无关的商业用途。',
    ],
  },
  {
    title: '五、第三方服务与数据流转',
    paragraphs: [
      '卧龙AI默认 供应商服务由本项目提供；用户选择其他供应商时，对应供应商或模型服务由该供应商提供。卧龙AI 不自行训练视频生成模型。用户选择的供应商、供应商服务或模型服务可能会接收并处理用户上传的素材、提示词和生成请求，其数据处理方式、存储地点、保留期限和权属规则以对应服务商的隐私政策和服务条款为准。',
      '用户应自行保管 API Key，并对使用该 Key 产生的请求和费用负责。因 Key 泄露、转借或配置错误产生的损失，由用户自行承担。',
      '本项目不会将用户素材用于与所选供应商无关的用途；法律法规另有规定或用户另行同意的除外。',
    ],
  },
  {
    title: '六、权利处理与维权',
    paragraphs: [
      '如权利人认为用户上传或生成的内容侵犯其合法权益，可向本项目提供有效通知。本项目有权根据法律法规和平台规则采取删除、屏蔽、断开链接、限制功能等必要措施。',
      '用户可授权本项目协助处理侵权投诉或维权事宜，但本项目没有强制代理诉讼的义务；是否采取法律行动由本项目根据具体情况决定。',
    ],
  },
  {
    title: '七、品牌与标识',
    paragraphs: [
      '“卧龙AI”名称、Logo、界面标识等归本项目所有。未经书面许可，用户不得将上述标识用于冒充官方、暗示合作关系、误导宣传或申请注册。',
      '生成内容中可能带有上游模型或供应商服务添加的水印、标识或元数据，用户应遵守对应服务商的使用要求。',
    ],
  },
  {
    title: '八、数据与日志',
    paragraphs: [
      '卧龙AI 的任务记录、素材缓存、生成结果和配置默认存储在用户本机。为保障软件运行、故障排查、计费和安全的必要范围，本项目可能记录运行日志、错误信息和任务状态。',
      '本项目不会将用户的输入内容或生成内容用于训练模型，但用户所选第三方供应商是否使用相关数据进行训练，需以该供应商的条款为准。',
    ],
  },
  {
    title: '九、协议更新',
    paragraphs: [
      '本项目可根据产品功能、上游服务或法律要求更新本协议，并通过软件页面公示。更新后的协议自公示之日起生效。',
    ],
  },
]

function errorText(error: unknown) {
  const text = error instanceof Error ? error.message : String(error)
  void window.video2.app.log('error', 'ui', text).catch(() => undefined)
  return text
}

// 复用提示里的「建议先下载原视频」单独红色加粗强调
const DOWNLOAD_HINT = '建议先下载原视频'

function MessageText({ text }: { text: string }) {
  const index = text.indexOf(DOWNLOAD_HINT)
  if (index < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, index)}
      <strong className="message-warn">{DOWNLOAD_HINT}</strong>
      {text.slice(index + DOWNLOAD_HINT.length)}
    </>
  )
}

// 删除中间素材时同步重排提示词里的 @图片N/@视频N/@音频N，避免编号错位。
function renumberMentions(
  text: string,
  kind: '图片' | '视频' | '音频',
  removedIndex: number,
): string {
  const removed = removedIndex + 1
  // 1) 先去掉对被删素材的引用（保留其余文字）。
  let out = text.replace(new RegExp(`@?${kind}${removed}(?!\\d)`, 'g'), '')
  // 2) 比被删编号大的引用依次前移一位。
  for (let n = removed + 1; n <= 60; n += 1) {
    out = out.replace(
      new RegExp(`(@?)${kind}${n}(?!\\d)`, 'g'),
      (_match: string, at: string) => `${at}${kind}${n - 1}`,
    )
  }
  return out
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

type MentionKind = '图片' | '视频' | '音频'

// 素材是否仍在提示词里被引用（@图片N / 图片N 都算，提示词里带空格也认）。
function mentionsMaterial(text: string, kind: MentionKind, index: number): boolean {
  return new RegExp(`@?${kind}\\s*${index + 1}(?!\\d)`).test(text)
}

function materialAt(
  kind: MentionKind,
  index: number,
  references: ReferenceImage[],
  videos: ReferenceImage[],
  audios: ReferenceImage[],
): ReferenceImage | undefined {
  if (kind === '图片') return references[index]
  if (kind === '视频') return videos[index]
  return audios[index]
}

// 纯文本 → 带内联缩略图 chip 的 HTML。#图片N 渲染成缩略图，视频/音频渲染成图标。
function renderPromptHtml(
  value: string,
  references: ReferenceImage[],
  videos: ReferenceImage[],
  audios: ReferenceImage[],
): string {
  // 换行必须转成 <br>：contentEditable 里裸 \n 会被当成普通空白折叠，
  // 重启恢复草稿、复用任务后原本的分段格式就没了。
  return escapeHtml(value.replace(/\r\n?/g, '\n')).replace(
    /@?(图片|视频|音频)\s*(\d{1,2})/g,
    (match: string, kind: string, num: string) => {
      const index = Number(num) - 1
      const item = materialAt(kind as MentionKind, index, references, videos, audios)
      if (!item) return match
      const label = `${kind}${num}`
      if (kind === '图片' && item.preview) {
        return `<span class="prompt-token" contenteditable="false" data-token="${label}"><img src="${item.preview}" alt="">${label}</span>`
      }
      const icon = kind === '图片' ? '🖼' : kind === '视频' ? '🎬' : '🎵'
      return `<span class="prompt-token" contenteditable="false" data-token="${label}"><span class="prompt-token-icon">${icon}</span>${label}</span>`
    },
  ).replace(/\n/g, '<br>')
}

function serializePrompt(root: HTMLElement): string {
  let out = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent || ''
      return
    }
    if (node instanceof HTMLElement && node.dataset.token) {
      out += `@${node.dataset.token}`
      return
    }
    if (node.nodeName === 'BR') {
      out += '\n'
      return
    }
    node.childNodes.forEach(walk)
  }
  root.childNodes.forEach(walk)
  return out.replace(/\u00a0/g, ' ').replace(/\n+$/, '')
}

// 提示词编辑器：@图片N 直接显示成内联缩略图，提交时仍序列化为纯文本。
function PromptEditor({
  value,
  onChange,
  references,
  videos,
  audios,
  mentionBelow = false,
}: {
  value: string
  onChange: (value: string) => void
  references: ReferenceImage[]
  videos: ReferenceImage[]
  audios: ReferenceImage[]
  /** true 时 @ 列表排在编辑器下方（不遮挡文字），用于放大编辑弹窗。 */
  mentionBelow?: boolean
}) {
  const editorRef = useRef<HTMLDivElement | null>(null)
  const rangeRef = useRef<Range | null>(null)
  const composingRef = useRef(false)
  const [mentionOpen, setMentionOpen] = useState(false)
  // 上方空间不够时把引用区翻到编辑器下方，避免整块被顶出可视区。
  const [mentionFlip, setMentionFlip] = useState(false)

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    // 输入过程中不重写 DOM（保留光标）；失焦后按最新文本和素材重新渲染 chip。
    if (document.activeElement === editor) return
    editor.innerHTML = renderPromptHtml(value, references, videos, audios)
    // DOM 已被重写，之前存的 Range 指向旧节点（offset 会变成 -1），必须丢弃。
    rangeRef.current = null
  }, [value, references, videos, audios])

  function detectMention() {
    const editor = editorRef.current
    const selection = window.getSelection()
    if (!editor || !selection || selection.rangeCount === 0) {
      setMentionOpen(false)
      return
    }
    const range = selection.getRangeAt(0)
    const node = range.startContainer
    if (!range.collapsed || !editor.contains(node) || node.nodeType !== Node.TEXT_NODE) {
      setMentionOpen(false)
      return
    }
    const before = (node.textContent || '').slice(0, range.startOffset)
    if (!before.endsWith('@')) {
      setMentionOpen(false)
      return
    }
    rangeRef.current = range.cloneRange()
    setMentionFlip(editor.getBoundingClientRect().top < 320)
    setMentionOpen(true)
  }

  function insertToken(kind: MentionKind, index: number) {
    const editor = editorRef.current
    if (!editor) return
    let range = rangeRef.current
    // 素材增删/外部同步会重写编辑器 DOM，旧 Range 的容器已脱离文档时浏览器把
    // offset 记成 -1（4294967295），再 setStart 就抛 IndexSizeError。失效时退化为
    // 末尾插入，保证 @ 一定能插进去，而不是整块崩掉。
    if (!range || !range.startContainer.isConnected || !editor.contains(range.startContainer)) {
      range = document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
    }
    // 触发用的 '@' 还没被消费：先删掉它，避免出现 @@图片1。
    const node = range.startContainer
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || ''
      const offset = Math.min(range.startOffset, text.length)
      if (offset > 0 && text.charAt(offset - 1) === '@') {
        const removeAt = document.createRange()
        removeAt.setStart(node, offset - 1)
        removeAt.setEnd(node, offset)
        removeAt.deleteContents()
        range.setStart(node, offset - 1)
        range.collapse(true)
      }
    }
    range.deleteContents()
    const token = document.createElement('span')
    token.className = 'prompt-token'
    token.contentEditable = 'false'
    token.dataset.token = `${kind}${index + 1}`
    const item = materialAt(kind, index, references, videos, audios)
    if (kind === '图片' && item?.preview) {
      const image = document.createElement('img')
      image.src = item.preview
      token.appendChild(image)
    } else {
      const icon = document.createElement('span')
      icon.className = 'prompt-token-icon'
      icon.textContent = kind === '图片' ? '🖼' : kind === '视频' ? '🎬' : '🎵'
      token.appendChild(icon)
    }
    token.appendChild(document.createTextNode(`${kind}${index + 1}`))
    range.insertNode(token)
    const space = document.createTextNode('\u00a0')
    token.after(space)
    const next = document.createRange()
    next.setStart(space, 1)
    next.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(next)
    setMentionOpen(false)
    onChange(serializePrompt(editor))
    editor.focus()
  }

  const items: Array<{ kind: MentionKind; index: number; item: ReferenceImage }> = [
    ...references.map((item, index) => ({ kind: '图片' as const, index, item })),
    ...videos.map((item, index) => ({ kind: '视频' as const, index, item })),
    ...audios.map((item, index) => ({ kind: '音频' as const, index, item })),
  ]

  return (
    <div className="prompt-wrap">
      <div
        ref={editorRef}
        className="prompt-editor"
        contentEditable
        suppressContentEditableWarning
        data-placeholder="描述主体、动作、镜头、光线和风格。输入 @ 可插入参考素材，图片会显示缩略图。"
        onInput={() => {
          if (composingRef.current) return
          const editor = editorRef.current
          if (!editor) return
          onChange(serializePrompt(editor))
          detectMention()
        }}
        onCompositionStart={() => {
          composingRef.current = true
        }}
        onCompositionEnd={() => {
          composingRef.current = false
          const editor = editorRef.current
          if (editor) onChange(serializePrompt(editor))
          detectMention()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setMentionOpen(false)
            event.preventDefault()
          }
        }}
        onBlur={() => {
          window.setTimeout(() => setMentionOpen(false), 120)
        }}
        onPaste={(event) => {
          event.preventDefault()
          const text = event.clipboardData.getData('text/plain')
          document.execCommand('insertText', false, text)
        }}
      />
      {mentionOpen && (
        <div className={mentionBelow ? 'mention-popover below' : mentionFlip ? 'mention-popover flip' : 'mention-popover'}>
          <div className="mention-head">插入引用</div>
          {items.length === 0 && <div className="mention-empty">先上传参考素材</div>}
          {items.map(({ kind, index, item }) => (
            <button
              type="button"
              className="mention-item"
              key={`${kind}-${item.reference_id}`}
              title={item.filename}
              onMouseDown={(event) => {
                event.preventDefault()
                insertToken(kind, index)
              }}
            >
              {kind === '图片' && item.preview ? (
                <img src={item.preview} alt="" />
              ) : (
                <span className="mention-box">{kind === '图片' ? '🖼' : kind === '视频' ? '🎬' : '🎵'}</span>
              )}
              <span>
                {kind}
                {index + 1}
                <small className="mention-name">{item.filename}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function updateErrorText(message: string) {
  if (/ERR_CONNECTION|ERR_INTERNET|ERR_NAME_NOT_RESOLVED|ETIMEDOUT|timeout|socket/i.test(message)) {
    return '连接更新服务器失败，请稍后重试或使用网盘手动下载。'
  }
  return message
}

function cny(value: number) {
  return `¥${value.toFixed(2).replace(/\.?0+$/, '')}`
}

function useRelayBalance(enabled: boolean, providerId: string, baseUrl: string) {
  const [result, setResult] = useState<RelayBalanceResult | null>(null)
  const [loading, setLoading] = useState(false)

  async function load(force = false) {
    setLoading(true)
    try {
      setResult(await window.video2.api.relayBalance(force))
    } catch (error) {
      setResult({
        supported: true,
        ok: false,
        balance: null,
        cached: false,
        stale: false,
        error: { code: 'client_error', message: errorText(error) },
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!enabled) {
      setResult(null)
      setLoading(false)
      return
    }
    void load()
  }, [enabled, providerId, baseUrl])

  return {
    result,
    loading,
    refresh: () => {
      if (enabled) void load(true)
    },
  }
}

function balanceAmount(result: RelayBalanceResult | null) {
  if (!result?.ok || !result.balance) return ''
  const value = result.balance.key_available ?? result.balance.available
  if (typeof value !== 'number') return ''
  return `${result.balance.currency === 'CNY' ? '¥' : `${result.balance.currency || ''} `}${value.toFixed(2)}`
}

function balanceText(result: RelayBalanceResult | null, loading: boolean) {
  if (loading && !result) return '查询中…'
  if (!result) return '未查询'
  if (result.ok) {
    const amount = balanceAmount(result)
    if (!amount) return '余额暂不可用'
    return result.warning ? `${amount}（${result.warning}）` : amount
  }
  return result.error?.message || '余额暂不可用'
}

function videoUrlExpired(url?: string | null): boolean {
  if (!url) return false
  try {
    const params = new URL(url).searchParams
    const rawDate = params.get('X-Tos-Date') || ''
    const expires = Number(params.get('X-Tos-Expires') || 0)
    if (!rawDate || !expires) return false
    const match = rawDate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/)
    if (!match) return false
    const signedAt = Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    )
    return signedAt + expires * 1000 <= Date.now()
  } catch {
    return false
  }
}

function formatBytes(value: number) {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let size = bytes / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(size >= 100 ? 0 : 1)} ${units[index]}`
}

function waitMediaEvent(target: HTMLMediaElement, event: string, timeoutMs = 12000) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('读取视频首帧超时'))
    }, timeoutMs)
    const onDone = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('无法读取视频首帧'))
    }
    const cleanup = () => {
      window.clearTimeout(timer)
      target.removeEventListener(event, onDone)
      target.removeEventListener('error', onError)
    }
    target.addEventListener(event, onDone, { once: true })
    target.addEventListener('error', onError, { once: true })
  })
}

async function createVideoThumbnail(bytes: ArrayBuffer): Promise<string> {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
  const video = document.createElement('video')
  video.src = url
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  try {
    await waitMediaEvent(video, 'loadedmetadata')
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    video.currentTime = duration > 0.3 ? Math.min(1, Math.max(0.1, duration / 5)) : 0
    await waitMediaEvent(video, 'seeked').catch(() => undefined)
    const width = 320
    const height = Math.max(1, Math.round(width * (video.videoHeight || 9) / (video.videoWidth || 16)))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')?.drawImage(video, 0, 0, width, height)
    return canvas.toDataURL('image/jpeg', 0.72)
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

function modelTagsText(item: {
  official?: boolean
  recommended?: boolean
  tags?: string[]
}) {
  const tags = new Set((item.tags || []).map((tag) => String(tag).toLowerCase()))
  if (item.official) tags.add('official')
  if (item.recommended) tags.add('recommended')
  const labels: string[] = []
  if (tags.has('official')) labels.push('官转')
  if (tags.has('recommended')) labels.push('推荐')
  return labels.length ? ` · ${labels.join(' · ')}` : ''
}

function modelLatencyText(stats: ModelInfo['stats'] | undefined) {
  const seconds = Number(stats?.avg_latency_sec || 0)
  if (seconds <= 0) return ''
  if (seconds >= 60) return `约${Math.max(1, Math.round(seconds / 60))}分钟`
  return `约${Math.round(seconds)}秒`
}

function modelLatencyShort(stats: ModelInfo['stats'] | undefined) {
  const text = modelLatencyText(stats)
  return text ? ` · ${text}` : ' · 耗时暂无'
}

function modelStatsText(stats: ModelInfo['stats'] | undefined) {
  if (!stats || stats.success_rate == null) return '成功率暂无'
  const percent = Math.round(stats.success_rate * 1000) / 10
  const samples = stats.total ?? stats.sample_count
  const suffix = samples ? `（${samples} 条）`
    : stats.window_hours ? `（近 ${stats.window_hours} 小时）` : ''
  const latency = modelLatencyText(stats)
  return `成功率 ${percent}%${suffix}${latency ? ` · ${latency}` : ''}`
}

function modelStatsShort(stats: ModelInfo['stats'] | undefined) {
  if (!stats || stats.success_rate == null) return ' · 成功率暂无'
  return ` · 成功率 ${Math.round(stats.success_rate * 1000) / 10}%`
}

function modelPriceLabel(pricing: ModelPricing | null | undefined, resolution: string) {
  if (!pricing) return ''
  if (pricing.mode === 'per_second') {
    const unit = pricing.by_resolution?.[resolution] ?? pricing.amount ?? 0
    return `${cny(unit)}/秒`
  }
  if (pricing.mode === 'per_request') return `${cny(pricing.amount || 0)}/次`
  if (pricing.estimate_5s) return `约${cny(pricing.estimate_5s)}/5秒`
  return `${cny(pricing.price_1k || 0)}/1K Token`
}

function priceDetail(pricing: ModelPricing | null | undefined, duration: number, resolution: string) {
  if (!pricing) return ''
  if (pricing.mode === 'per_second') {
    const unit = pricing.by_resolution?.[resolution] ?? pricing.amount ?? 0
    return `按秒计价（${resolution}）：${cny(unit)}/秒，当前 ${duration} 秒约 ${cny(unit * duration)}`
  }
  if (pricing.mode === 'per_request') {
    // 按次模型也可能按分辨率分档定价：当前清晰度有价就按当前档显示。
    const tiers = pricing.by_resolution || {}
    const unit = tiers[resolution] ?? pricing.amount ?? 0
    const hasTiers = Object.keys(tiers).length > 1
    return hasTiers ? `按次计价（${resolution}）：${cny(unit)}/次` : `按次计价：${cny(unit)}/次`
  }
  if (pricing.estimate_5s) {
    return `按 Token 计费：${duration} 秒约 ${cny(pricing.estimate_5s * duration / 5)}（估算，实际以账单为准）`
  }
  return `按 Token 计费：${cny(pricing.price_1k || 0)}/1K Token，实际以账单为准`
}

// 分档价格：上游不少模型不同清晰度不同价（按秒/按次都有），把各档一次列全并标出
// 当前清晰度，避免用户以为所有档位一个价。
function resolutionPricesText(pricing: ModelPricing | null | undefined, resolution: string) {
  if (!pricing?.by_resolution) return ''
  // 按清晰度数值排序（480P < 720P < 768P < 1080P < 2K < 4K），不要用字典序。
  const rank = (key: string) => {
    const value = key.toLowerCase()
    const digits = Number((value.match(/(\d+)/) || [])[1] || 0)
    return value.endsWith('k') ? digits * 1000 : digits
  }
  const tiers = Object.entries(pricing.by_resolution)
    .filter(([, value]) => typeof value === 'number' && value > 0)
    .sort(([a], [b]) => rank(a) - rank(b))
  if (tiers.length < 2) return ''
  const unit = pricing.mode === 'per_second' ? '/秒' : pricing.mode === 'per_request' ? '/次' : ''
  if (!unit) return ''
  return '分档价格：' + tiers
    .map(([key, value]) => {
      const mark = key.toLowerCase() === resolution.toLowerCase() ? '（当前）' : ''
      return `${key.toUpperCase()} ${cny(value)}${unit}${mark}`
    })
    .join(' · ')
}

// 单个清晰度的单价后缀，用在清晰度下拉里，一眼看出切档的价差。
function resolutionUnitPrice(pricing: ModelPricing | null | undefined, resolution: string) {
  const value = pricing?.by_resolution?.[resolution]
  if (!value || !pricing) return ''
  if (pricing.mode === 'per_second') return `${cny(value)}/秒`
  if (pricing.mode === 'per_request') return `${cny(value)}/次`
  return ''
}

// 能力提示：选完模型就能看到能不能传参考图/视频/音频，不用等上传入口变灰才明白。
// 缺字段按「不支持」处理，与提交校验同一口径。
function modelCapabilitiesText(info: ModelInfo | undefined) {
  if (!info) return ''
  const parts: string[] = []
  const imageCap = Number(info.ref_image_cap || 0)
  if (imageCap > 0) parts.push(`参考图 ≤${imageCap} 张`)
  const videoCap = Number(info.ref_video_cap || 0)
  parts.push(videoCap > 0 ? `参考视频 ≤${videoCap} 段` : '不支持参考视频')
  const audioCap = Number(info.ref_audio_cap || 0)
  parts.push(audioCap > 0
    ? `参考音频 ≤${audioCap} 段`
    : (info.supports_ref_audio ? '支持参考音频（数量未标注）' : '不支持参考音频'))
  return parts.join(' · ')
}

/** 复制纯文本到剪贴板（原生 WebView / 浏览器通用）。 */
async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 回退到 execCommand。
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

/** 根据常见供应商/上游错误给出排查提示。 */
function taskErrorHint(message: string): string {
  const text = String(message || '')
  if (/upstream_rejected|Request rejected by upstream/i.test(text)) {
    return '上游拒绝了本次请求参数：常见原因是模型不支持所选时长/清晰度、参考素材数量或格式不符、提示词内容被拦截。可调整参数后点「复用」重新提交。'
  }
  if (/insufficient_quota|余额|额度|quota/i.test(text)) return '账户余额或额度不足，请到设置里检查供应商余额。'
  if (/rate_limit|too many requests|429/i.test(text)) return '请求过于频繁，请稍等片刻再试。'
  if (/timeout|超时|502|503|504/i.test(text)) return '上游或网络暂时不稳定，可稍后点「手动捞回」或复用重试。'
  return ''
}

/** 任务详情里的失败原因块：完整错误码 + 可复制 + 排查提示。 */
function TaskErrorBlock({ message }: { message: string }) {
  const [copied, setCopied] = useState(false)
  const hint = taskErrorHint(message)
  return (
    <div className="detail-error">
      <div className="detail-error-head">
        <strong>失败原因 / 错误码</strong>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            void copyPlainText(message).then((ok) => {
              if (!ok) return
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            })
          }}
        >
          {copied ? '已复制' : '复制错误'}
        </button>
      </div>
      <p className="detail-error-text">{message}</p>
      {hint && <p className="detail-error-hint">{hint}</p>}
    </div>
  )
}

export function CreatePage({
  onOpenTasks,
  onBack,
  downloaded,
  onDownloaded,
  reuseTarget,
  onReuseConsumed,
  onReuse,
  modelsVersion = 0,
}: {
  onOpenTasks?: () => void
  /** 安卓端：创作页顶部返回按钮（回到首页）。 */
  onBack?: () => void
  downloaded: Record<string, string>
  onDownloaded: (taskId: string, path: string) => void
  reuseTarget: { task: VideoTask; number: number } | null
  onReuseConsumed: () => void
  onReuse: (task: VideoTask, number: number) => void
  modelsVersion?: number
}) {
  const restoredDraft = useRef(parseDraft(window.localStorage.getItem(CREATE_DRAFT_KEY))).current
  const [generators, setGenerators] = useState<GeneratorInfo[]>([])
  const [generatorKind, setGeneratorKind] = useState('newapi')
  const [model, setModel] = useState(restoredDraft?.model || '')
  const [prompt, setPrompt] = useState(restoredDraft?.prompt || '')
  const [duration, setDuration] = useState(restoredDraft?.duration || 5)
  const [aspectRatio, setAspectRatio] = useState(restoredDraft?.aspectRatio || '9:16')
  const [resolution, setResolution] = useState(restoredDraft?.resolution || '720p')
  const [references, setReferences] = useState<ReferenceImage[]>(restoredMedia(restoredDraft?.references))
  const [videos, setVideos] = useState<ReferenceImage[]>(restoredMedia(restoredDraft?.videos))
  const [audios, setAudios] = useState<ReferenceImage[]>(restoredMedia(restoredDraft?.audios))
  const [providers, setProviders] = useState<ProviderProfile[]>([])
  const [activeProviderId, setActiveProviderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [modelRefreshing, setModelRefreshing] = useState(false)
  const modelRefreshingRef = useRef(false)
  const startupRefreshDone = useRef(false)
  const [message, setMessage] = useState('')
  // 提示词放大编辑弹层：草稿确认后才写回创作页。
  const [expandedPrompt, setExpandedPrompt] = useState(false)
  const [promptDraft, setPromptDraft] = useState('')
  // 移除被引用素材时，把提示显示在对应素材卡片下面，5 秒后自动消失。
  const [removeHint, setRemoveHint] = useState<{ id: string; text: string } | null>(null)
  // 移除素材前统一弹确认：删除后编号会重排，避免误删。
  const [pendingRemove, setPendingRemove] = useState<{
    kind: '图片' | '视频' | '音频'
    index: number
    name: string
  } | null>(null)
  // 侧栏任务详情：成功/失败都能看，提示词按原样展示。
  const [sideDetail, setSideDetail] = useState<VideoTask | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const dragDepth = useRef(0)
  const [dropUploading, setDropUploading] = useState(0)
  // 提交成功后锁定 5 秒，按钮显示倒计时，防止连点重复提交。
  const [submitCooldown, setSubmitCooldown] = useState(0)
  const submitLockRef = useRef(false)

  useEffect(() => {
    if (submitCooldown <= 0) return
    const timer = window.setTimeout(() => {
      setSubmitCooldown((value) => Math.max(0, value - 1))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [submitCooldown])

  // 草稿只存了素材元数据（本地存储超限时预览图会被裁掉）时，启动后从本机素材库补回参考图预览。
  useEffect(() => {
    const missing = references.filter((item) => !item.preview)
    if (!missing.length) return
    let alive = true
    void Promise.all(
      missing.map((item) => window.video2.api.referenceMedia(item.reference_id).catch(() => null)),
    ).then((loaded) => {
      if (!alive) return
      const previews = new Map<string, string>()
      for (const item of loaded) {
        if (item?.preview) previews.set(item.reference_id, item.preview)
      }
      if (!previews.size) return
      setReferences((current) =>
        current.map((item) =>
          !item.preview && previews.has(item.reference_id)
            ? { ...item, preview: previews.get(item.reference_id) as string }
            : item,
        ),
      )
    })
    return () => {
      alive = false
    }
  }, [])

  const generator = generators.find((item) => item.kind === generatorKind) || generators[0]
  const modelInfo = generator?.models.find((item) => item.value === model)
  const [billingFilter, setBillingFilter] = useState<BillingFilter>('all')
  const [modelQuery, setModelQuery] = useState('')
  const filteredModels = (billing: BillingFilter, query: string) =>
    (generator?.models || []).filter((item) =>
      (billing === 'all' || item.pricing?.mode === billing) && matchModelQuery(item, query),
    )
  const billingModels = filteredModels(billingFilter, modelQuery)

  // 筛选/搜索后如果当前模型不在结果里，自动切到第一个可用模型并同步时长、清晰度。
  function ensureModelInList(list: ModelInfo[]) {
    if (list.length === 0 || list.some((item) => item.value === model)) return
    const first = list[0]
    setModel(first.value)
    const nextResolution = first.resolutions?.includes(resolution)
      ? resolution
      : (first.resolutions?.[0] || resolution)
    const nextDurations = durationOptionsFor(first, first.durations?.length ? first.durations : [duration], nextResolution)
    if (!nextDurations.includes(duration)) setDuration(nearestDuration(nextDurations, duration))
    if (nextResolution !== resolution) setResolution(nextResolution)
  }

  function applyBillingFilter(next: BillingFilter) {
    setBillingFilter(next)
    ensureModelInList(filteredModels(next, modelQuery))
  }

  function applyModelQuery(next: string) {
    setModelQuery(next)
    ensureModelInList(filteredModels(billingFilter, next))
  }
  const videoCap = modelInfo?.ref_video_cap || 0
  const audioCap = modelInfo?.ref_audio_cap || 0
  // 提示词上限优先用供应商 prompt_max_chars，缺失时按网关默认 30000。
  const promptLimit = Number(modelInfo?.prompt_max_chars || 0) || 30000
  const isSeedance25 = /seedance[-_.]?2[-_.]5/i.test(model)
  const activeProvider = providers.find((item) => item.active)
  const {
    result: relayBalance,
    loading: balanceLoading,
    refresh: refreshBalance,
  } = useRelayBalance(
    Boolean(activeProvider?.default_relay),
    activeProvider?.id || '',
    activeProvider?.base_url || '',
  )
  const allDurationOptions = modelInfo?.durations?.length
    ? modelInfo.durations
    : generator?.duration_steps || generator?.durations || [5, 10, 15]
  const durationOptions = durationOptionsFor(modelInfo, allDurationOptions, resolution)
  const resolutionDurationRule = modelInfo?.duration_by_resolution?.[resolution]
    || modelInfo?.duration_by_resolution?.[resolution.toLowerCase()]
  const durationScoped = Boolean(resolutionDurationRule?.length)
  const resolutionOptions = modelInfo?.resolutions?.length
    ? modelInfo.resolutions
    : generator?.resolutions || ['720p']
  const durationIndex = Math.max(0, durationOptions.indexOf(duration))

  // 切换模型/清晰度、异步目录到达或复用旧任务后，自动修正到当前档位合法值。
  useEffect(() => {
    if (!modelInfo || !durationOptions.length || durationOptions.includes(duration)) return
    const next = nearestDuration(durationOptions, duration)
    setDuration(next)
    if (durationScoped) {
      setMessage(`已按 ${resolution} 的时长限制调整为 ${next} 秒`)
    }
  }, [modelInfo, resolution, duration, durationOptions, durationScoped])

  // 模型支持的清晰度变了（例如上游只给 720p）时，把失联的旧档位切回第一档，
  // 避免下拉显示 720p、实际提交的仍是旧 1080p。
  useEffect(() => {
    if (!resolutionOptions.length || resolutionOptions.includes(resolution)) return
    // 旧草稿或旧缓存里的 720p 等同档别名优先映射（如 720p → 768p），避免直接掉到 480p。
    const mapped = aliasResolution(resolution, resolutionOptions)
    setResolution(mapped || resolutionOptions[0])
  }, [modelInfo, resolution, resolutionOptions])

  function applyGenerators(models: GeneratorInfo[]) {
    setGenerators(models)
    const first = models[0]
    const available = new Set(
      models.flatMap((item: GeneratorInfo) => item.models.map((entry) => entry.value)),
    )
    setGeneratorKind(first?.kind || 'newapi')
    // 已有草稿时保留用户选的模型：仅当它不在新列表里才回落到默认，避免提交失效模型。
    setModel((current) => (current && available.has(current) ? current : first?.models[0]?.value || ''))
    if (!restoredDraft) {
      setDuration(first?.models[0]?.durations?.[0] || first?.duration_steps?.[0] || 5)
      setAspectRatio(first?.aspect_ratios?.[0] || '9:16')
      setResolution(first?.models[0]?.resolutions?.[0] || first?.resolutions?.[0] || '720p')
    }
  }

  async function loadGenerators() {
    try {
      const result = await window.video2.api.models()
      applyGenerators(result.models)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function refreshModelInfo(silent = false) {
    if (modelRefreshingRef.current) return
    modelRefreshingRef.current = true
    setModelRefreshing(true)
    try {
      const result = await window.video2.api.refreshModels()
      applyGenerators(result.models)
      if (!silent) setMessage('模型信息已更新')
    } catch (error) {
      if (!silent) setMessage(errorText(error))
    } finally {
      modelRefreshingRef.current = false
      setModelRefreshing(false)
    }
  }

  // 提示词、参考素材和基础参数写入本地草稿，切模型、切页或重启后自动恢复。
  useEffect(() => {
    const draft: CreateDraft = {
      model, prompt, duration, aspectRatio, resolution, references, videos, audios,
    }
    const save = (value: CreateDraft) => {
      const payload = serializeDraft(value)
      if (payload) window.localStorage.setItem(CREATE_DRAFT_KEY, payload)
      else window.localStorage.removeItem(CREATE_DRAFT_KEY)
    }
    try {
      save(draft)
    } catch {
      // 预览图多到超出本地存储上限时，退化为只保存素材元数据。
      try {
        const slim = (items: ReferenceImage[]) => items.map((item) => ({
          reference_id: item.reference_id,
          filename: item.filename,
          compressed: item.compressed,
          original_size: item.original_size,
          size: item.size,
        }))
        save({ ...draft, references: slim(references), videos: slim(videos), audios: slim(audios) })
      } catch {
        // 本地存储不可用时不影响正常编辑。
      }
    }
  }, [model, prompt, duration, aspectRatio, resolution, references, videos, audios])

  useEffect(() => {
    void loadGenerators()
    window.video2.api.providers()
      .then((result) => {
        setProviders(result.providers)
        const active = result.providers.find((item) => item.active)
        setActiveProviderId(active?.id || '')
      })
      .catch((error) => setMessage(errorText(error)))
  }, [modelsVersion])

  // 启动时后台强制刷新一次模型价格/能力，成功后静默更新下拉，不打扰正常使用。
  useEffect(() => {
    if (startupRefreshDone.current) return
    startupRefreshDone.current = true
    void refreshModelInfo(true)
  }, [])

  useEffect(() => {
    if (!removeHint) return
    const timer = window.setTimeout(() => setRemoveHint(null), 5000)
    return () => window.clearTimeout(timer)
  }, [removeHint])

  // 侧栏只展示最近 6 条，但编号必须按全部任务算，否则侧栏编号会从 1 重来。
  const [allSideTasks, setAllSideTasks] = useState<VideoTask[]>([])
  const sideTasks = allSideTasks.slice(0, 6)
  const taskNumbers = taskNumberMap(allSideTasks)
  // 复用模式：记住被复用的任务 id 和编号，提交时覆盖原任务而不是新建。
  const [reuseId, setReuseId] = useState('')
  const [reuseNo, setReuseNo] = useState(0)

  useEffect(() => {
    if (!reuseTarget) return
    void applyReuse(reuseTarget.task, reuseTarget.number)
    onReuseConsumed()
  }, [reuseTarget])

  async function applyReuse(task: VideoTask, number: number) {
    setModel(task.model)
    setPrompt(task.prompt)
    setDuration(task.duration)
    setAspectRatio(task.aspect_ratio)
    setResolution(task.resolution)
    setReuseId(task.id)
    setReuseNo(number)
    try {
      const load = (ids: string[] | undefined) =>
        Promise.all((ids || []).map((id) => window.video2.api.referenceMedia(id)))
      const [images, vids, auds] = await Promise.all([
        load(task.reference_ids),
        load(task.reference_video_ids),
        load(task.reference_audio_ids),
      ])
      setReferences(images)
      setVideos(vids)
      setAudios(auds)
      setMessage(`可直接改提示词和素材，点「生成」会覆盖这条任务（编号不变）建议先下载原视频`)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function loadSideTasks() {
    try {
      const result = await window.video2.api.tasks()
      setAllSideTasks(result.tasks)
    } catch {
      // 侧栏任务只是辅助信息，失败不打扰主流程。
    }
  }

  // 创作页右侧任务面板：进页面加载一次，之后每 8 秒刷新进度。
  useEffect(() => {
    void loadSideTasks()
    const timer = window.setInterval(() => void loadSideTasks(), 8000)
    return () => window.clearInterval(timer)
  }, [])





  const [sideDownloading, setSideDownloading] = useState('')
  const [sidePreviewing, setSidePreviewing] = useState('')
  const [sidePreview, setSidePreview] = useState<{ taskId: string; url: string } | null>(null)

  useEffect(() => {
    return () => {
      if (sidePreview) URL.revokeObjectURL(sidePreview.url)
    }
  }, [sidePreview])

  async function previewSideTask(taskId: string) {
    setSidePreviewing(taskId)
    setMessage('')
    try {
      const bytes = await window.video2.api.previewTask(taskId)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      setSidePreview({ taskId, url })
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setSidePreviewing('')
    }
  }

  async function downloadSideTask(taskId: string) {
    setSideDownloading(taskId)
    setMessage(isMobileClient() ? '正在准备视频，请稍候…' : '正在下载视频…')
    try {
      const path = await window.video2.api.downloadTask(taskId)
      onDownloaded(taskId, path)
      setMessage(`已下载：${path}`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setSideDownloading('')
    }
  }

  async function switchProvider(providerId: string) {
    if (!providerId || providerId === activeProviderId) return
    setBusy(true)
    setMessage('')
    try {
      const result = await window.video2.api.activateProvider(providerId)
      setProviders(result.providers)
      setActiveProviderId(providerId)
      await loadGenerators()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function selectReferences() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectReferences()
      const uploaded: ReferenceImage[] = []
      let compressed = false
      for (const path of paths) {
        const item = await window.video2.api.uploadReference(path)
        if (item.compressed) compressed = true
        uploaded.push(item)
      }
      setReferences((current) => [...current, ...uploaded])
      if (compressed) setMessage('部分参考图超过 10MB，已自动压缩后上传')
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function selectVideos() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectVideos()
      const uploaded: ReferenceImage[] = []
      for (const path of paths) uploaded.push(await window.video2.api.uploadReferenceVideo(path))
      setVideos((current) => [...current, ...uploaded].slice(0, videoCap))
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function selectAudios() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectAudios()
      const uploaded: ReferenceImage[] = []
      for (const path of paths) uploaded.push(await window.video2.api.uploadReferenceAudio(path))
      setAudios((current) => [...current, ...uploaded].slice(0, audioCap))
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function uploadDroppedFiles(paths: string[]) {
    const imageCap = modelInfo?.ref_image_cap || generator?.ref_image_cap || 9
    const plan = planMaterialDrop(paths, {
      image: { existing: references.length, cap: imageCap },
      video: { existing: videos.length, cap: videoCap },
      audio: { existing: audios.length, cap: audioCap },
    })
    const failures = [...plan.rejected]
    const total = Object.values(plan.accepted).reduce((sum, items) => sum + items.length, 0)
    if (total === 0) {
      setMessage(failures.join('；') || '没有识别到可上传的素材')
      return
    }

    setBusy(true)
    setDropUploading(total)
    setMessage('')
    let uploadedCount = 0
    let compressed = false
    const uploaders: Record<MaterialKind, (path: string) => Promise<ReferenceImage>> = {
      image: window.video2.api.uploadReference,
      video: window.video2.api.uploadReferenceVideo,
      audio: window.video2.api.uploadReferenceAudio,
    }
    const setters: Record<MaterialKind, (items: ReferenceImage[]) => void> = {
      image: (items) => setReferences((current) => [...current, ...items]),
      video: (items) => setVideos((current) => [...current, ...items]),
      audio: (items) => setAudios((current) => [...current, ...items]),
    }

    for (const kind of ['image', 'video', 'audio'] as const) {
      const uploaded: ReferenceImage[] = []
      for (const path of plan.accepted[kind]) {
        try {
          const item = await uploaders[kind](path)
          if (item.compressed) compressed = true
          uploaded.push(item)
          uploadedCount += 1
        } catch (error) {
          const name = path.split(/[\\/]/).pop() || path
          failures.push(`${name}：${errorText(error)}`)
        }
      }
      if (uploaded.length) setters[kind](uploaded)
    }

    setBusy(false)
    setDropUploading(0)
    const success = `已上传 ${uploadedCount} 个素材${compressed ? '，部分图片已自动压缩' : ''}`
    setMessage([success, ...failures].join('；'))
  }

  function hasDraggedFiles(event: DragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes('Files')
  }

  function onDragEnter(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragActive(true)
  }

  function onDragOver(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
  }

  function onDragLeave(event: DragEvent<HTMLElement>) {
    if (!dragActive) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragActive(false)
  }

  async function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    event.stopPropagation()
    dragDepth.current = 0
    setDragActive(false)
    await handleDroppedFiles(Array.from(event.dataTransfer.files))
  }

  // 拖入文件的统一入口：创作页内、侧边栏、页面空白处都走这里。
  async function handleDroppedFiles(files: File[]) {
    if (busy || dropUploading) {
      setMessage('正在处理上一个操作，请稍后再拖入')
      return
    }
    const paths = files
      .map((file) => window.video2.app.pathForFile(file))
      .filter(Boolean)
    if (!paths.length) {
      setMessage('没有读取到拖入文件的路径，请使用上传按钮选择素材')
      return
    }
    await uploadDroppedFiles(paths)
  }

  // 拖到创作页之外的空白处时，浏览器默认会尝试直接打开文件；
  // 这里统一兜底：只要创作页可见，窗口任何位置的拖放都按素材上传处理。
  const dropFilesRef = useRef<(files: File[]) => Promise<void>>(async () => {})
  useEffect(() => {
    dropFilesRef.current = handleDroppedFiles
  })
  useEffect(() => {
    function createVisible() {
      const zone = document.querySelector('.create-drop-zone')
      return zone !== null && zone.closest('[hidden]') === null
    }
    function onWindowDragOver(event: globalThis.DragEvent) {
      if (!createVisible() || !event.dataTransfer) return
      if (!Array.from(event.dataTransfer.types).includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
    function onWindowDrop(event: globalThis.DragEvent) {
      if (!createVisible()) return
      event.preventDefault()
      const files = Array.from(event.dataTransfer?.files || [])
      dragDepth.current = 0
      setDragActive(false)
      if (files.length) void dropFilesRef.current(files)
    }
    window.addEventListener('dragover', onWindowDragOver)
    window.addEventListener('drop', onWindowDrop)
    return () => {
      window.removeEventListener('dragover', onWindowDragOver)
      window.removeEventListener('drop', onWindowDrop)
    }
  }, [])

  // 点「移除」先弹确认；仍在提示词里被引用的素材直接锁定，不允许删除。
  function askRemove(kind: '图片' | '视频' | '音频', index: number) {
    const list = kind === '图片' ? references : kind === '视频' ? videos : audios
    const item = list[index]
    if (!item) return
    if (mentionsMaterial(prompt, kind, index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPendingRemove({ kind, index, name: item.filename })
  }

  function confirmRemove() {
    if (!pendingRemove) return
    const { kind, index } = pendingRemove
    setPendingRemove(null)
    if (kind === '图片') removeReference(index)
    else if (kind === '视频') removeVideo(index)
    else removeAudio(index)
  }

  function removeReference(index: number) {
    const item = references[index]
    if (!item) return
    if (mentionsMaterial(prompt, '图片', index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPrompt((current) => renumberMentions(current, '图片', index))
    setReferences((current) => current.filter((ref) => ref.reference_id !== item.reference_id))
  }

  function removeVideo(index: number) {
    const item = videos[index]
    if (!item) return
    if (mentionsMaterial(prompt, '视频', index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPrompt((current) => renumberMentions(current, '视频', index))
    setVideos((current) => current.filter((ref) => ref.reference_id !== item.reference_id))
  }

  function removeAudio(index: number) {
    const item = audios[index]
    if (!item) return
    if (mentionsMaterial(prompt, '音频', index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPrompt((current) => renumberMentions(current, '音频', index))
    setAudios((current) => current.filter((ref) => ref.reference_id !== item.reference_id))
  }

  async function submit() {
    if (submitLockRef.current || submitCooldown > 0) return
    if (!prompt.trim()) {
      setMessage('请先填写画面描述')
      return
    }
    if (prompt.length > promptLimit) {
      setMessage(`提示词最多 ${promptLimit} 字符，当前 ${prompt.length} 字符，请精简后再提交`)
      return
    }
    const submitDuration = durationOptions.includes(duration)
      ? duration
      : nearestDuration(durationOptions, duration)
    if (submitDuration !== duration) setDuration(submitDuration)
    submitLockRef.current = true
    setBusy(true)
    setMessage('')
    try {
      const payload = {
        prompt,
        model,
        duration: submitDuration,
        aspect_ratio: aspectRatio,
        resolution,
        reference_ids: references.map((item) => item.reference_id),
        reference_video_ids: videoCap ? videos.slice(0, videoCap).map((item) => item.reference_id) : [],
        reference_audio_ids: audioCap ? audios.slice(0, audioCap).map((item) => item.reference_id) : [],
      }
      // 复用模式：覆盖原任务后重新排队，任务编号（创建时间）不变。
      const created = reuseId
        ? await window.video2.api.reuseTask(reuseId, payload)
        : await window.video2.api.createTask(payload)
      // 提交后保留提示词和参考素材，方便连续微调、批量出片。
      setMessage(reuseId
        ? `已覆盖任务 #${reuseNo} 并重新排队，编号不变。5 秒后可再次提交。`
        : `任务已提交：${created.task_id}。5 秒后可再次提交下一条。`)
      setReuseId('')
      setSubmitCooldown(5)
      void loadSideTasks()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
      submitLockRef.current = false
    }
  }

  return (
    <section
      className={`page create-drop-zone${dragActive ? ' drag-active' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(event) => void onDrop(event)}
    >
      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <strong>松开即可上传素材</strong>
          <span>图片、视频、音频会自动分类；不支持或超出数量的文件会单独提示</span>
        </div>
      )}
      {isMobileClient() && onBack && (
        <button type="button" className="m-create-back" onClick={onBack}>
          <span aria-hidden="true">‹</span>
          返回首页
        </button>
      )}
      <div className="page-head">
        <div>
          <h1>视频创作</h1>
          <p>上传参考图，描述画面，选择模型后提交生成；也可以直接把素材拖进本页。</p>
        </div>
        <span className="pill">Lite</span>
      </div>

      {dropUploading > 0 && (
        <div className="drop-upload-status" role="status">
          正在上传 {dropUploading} 个拖入素材，请稍候…
        </div>
      )}

      <div className="create-layout">
        <div className="card form-card">
          <label className="field">
            <span>供应商</span>
            <select
              value={activeProviderId}
              onChange={(event) => void switchProvider(event.target.value)}
              disabled={busy || providers.length === 0}
            >
              {providers.length === 0 && <option value="">未配置供应商</option>}
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.provider_name}{provider.active ? '（当前）' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="path-hint">
            {providers.length > 1
              ? '切换供应商会同时切换供应商地址、Key 和模型列表。'
              : '供应商和 Key 在“设置 → 供应商”中管理。'}
          </div>
          {activeProvider?.default_relay && (
            <div className={`balance-line${relayBalance?.ok ? '' : ' balance-line-muted'}`}>
              <span>余额</span>
              <strong>{balanceText(relayBalance, balanceLoading)}</strong>
              <button className="link-button" onClick={refreshBalance} disabled={balanceLoading}>
                {balanceLoading ? '刷新中…' : '刷新'}
              </button>
            </div>
          )}

          <div className="field">
            <div className="field-head">
              <span>模型</span>
              <div className="billing-filter">
                <button
                  type="button"
                  className="model-refresh"
                  onClick={() => void refreshModelInfo()}
                  disabled={modelRefreshing}
                  title="从上游重新获取模型价格、能力、清晰度与时长"
                >
                  {modelRefreshing ? '更新中…' : '更新模型信息'}
                </button>
                {([
                  ['all', '全部'],
                  ['per_request', '按次'],
                  ['per_second', '按秒'],
                  ['token', '按Token'],
                ] as const).map(([value, text]) => (
                  <button
                    key={value}
                    type="button"
                    className={billingFilter === value ? 'active' : ''}
                    onClick={() => applyBillingFilter(value)}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
            <input
              className="model-search"
              value={modelQuery}
              placeholder="搜索模型：SD2.5 / 可灵 / 万相 / H3"
              onChange={(event) => applyModelQuery(event.target.value)}
            />
            <div className="model-presets">
              {MODEL_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={
                    normalizeModelText(modelQuery) === normalizeModelText(preset.query) ? 'active' : ''
                  }
                  onClick={() => applyModelQuery(
                    normalizeModelText(modelQuery) === normalizeModelText(preset.query)
                      ? ''
                      : preset.query,
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <select value={model} onChange={(event) => {
              const nextModel = event.target.value
              const nextInfo = generator?.models.find((item) => item.value === nextModel)
              const nextResolution = nextInfo?.resolutions?.includes(resolution)
                ? resolution
                : (nextInfo?.resolutions?.[0] || resolution)
              const nextDurations = durationOptionsFor(
                nextInfo,
                nextInfo?.durations?.length ? nextInfo.durations : [duration],
                nextResolution,
              )
              setModel(nextModel)
              if (!nextDurations.includes(duration)) {
                setDuration(nearestDuration(nextDurations, duration))
              }
              if (nextResolution !== resolution) setResolution(nextResolution)
            }}>
              {billingModels.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                  {item.pricing ? ` · ${modelPriceLabel(item.pricing, resolution)}` : ' · 价格未收录'}
                  {modelStatsShort(item.stats)}
                  {modelLatencyShort(item.stats)}
                  {modelTagsText(item)}
                </option>
              ))}
            </select>
            {billingModels.length === 0 ? (
              <span className="field-hint">
                没有匹配的模型，换个关键词或切回「全部」。
              </span>
            ) : (
              <span className="field-hint">共 {billingModels.length} 个模型</span>
            )}
          </div>
          {generator && generator.models.length === 0 && (
            <div className="notice">
              尚未同步模型。请先到“设置 → 供应商”配置地址和 Key，拉取模型并勾选保存。
            </div>
          )}
          {modelInfo?.pricing && (
            <div className="price-hint">{priceDetail(modelInfo.pricing, duration, resolution)}</div>
          )}
          {modelInfo?.pricing && resolutionPricesText(modelInfo.pricing, resolution) && (
            <div className="path-hint">{resolutionPricesText(modelInfo.pricing, resolution)}</div>
          )}
          {modelInfo?.stats?.success_rate != null && (
            <div className="path-hint">{modelStatsText(modelInfo.stats)}</div>
          )}
          {modelInfo && (
            <div className="cap-hint">{modelCapabilitiesText(modelInfo)}</div>
          )}

          <div className="field-row">
            <label className="field">
              <span>时长</span>
              <div className="duration-slider">
                <div className="duration-value">
                  <strong>{duration}</strong><span>秒</span>
                  {isMobileClient() && (
                    <em className="duration-words">建议口播约 {suggestedNarrationWords(duration)} 字</em>
                  )}
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, durationOptions.length - 1)}
                  step={1}
                  value={durationIndex}
                  onChange={(event) => setDuration(durationOptions[Number(event.target.value)] || duration)}
                  disabled={busy || durationOptions.length <= 1}
                />
                <div className="duration-range-labels">
                  <span>
                    {durationOptions[0]}–{durationOptions[durationOptions.length - 1]} 秒
                    {durationScoped ? `（${resolution} 专属范围）` : ''}
                  </span>
                  {durationScoped && <span>该清晰度上限 {durationOptions[durationOptions.length - 1]} 秒</span>}
                </div>
              </div>
            </label>
            <label className="field">
              <span>画面比例</span>
              <select value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value)}>
                {(generator?.aspect_ratios || ['9:16', '16:9', '1:1']).map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>清晰度</span>
              <select value={resolution} onChange={(event) => setResolution(event.target.value)}>
                {resolutionOptions.map((value) => (
                  <option key={value} value={value}>
                    {value}{resolutionUnitPrice(modelInfo?.pricing, value) ? `（${resolutionUnitPrice(modelInfo?.pricing, value)}）` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="reference-head">
            <div>
              <strong>参考图</strong>
              <span>
                最多 {modelInfo?.ref_image_cap || generator?.ref_image_cap || 9} 张；单张超过 10MB
                自动压缩，原图最大 100MB
                {references.length > 0
                  ? `；已选 ${references.length} 张，共 ${(
                      references.reduce((sum, item) => sum + (item.size || 0), 0) /
                      1024 /
                      1024
                    ).toFixed(1)}MB`
                  : ''}
              </span>
            </div>
            <button className="secondary" onClick={selectReferences} disabled={busy}>上传图片</button>
          </div>
          <div className="reference-grid">
            {references.map((item, index) => (
              <div
                className="reference-item"
                key={item.reference_id}
                title={
                  item.compressed && item.original_size
                    ? `${item.filename} · 已压缩 ${(item.original_size / 1024 / 1024).toFixed(1)}→${(item.size / 1024 / 1024).toFixed(1)}MB`
                    : item.filename
                }
              >
                {item.preview && <img src={item.preview} alt={`图片${index + 1}`} />}
                <span>图片{index + 1}</span>
                <small className="reference-name">{item.filename}</small>
                <button onClick={() => askRemove('图片', index)}>移除</button>
                {removeHint?.id === item.reference_id && <em className="item-error">{removeHint.text}</em>}
              </div>
            ))}
            {references.length === 0 && <div className="empty-reference">尚未上传参考图</div>}
          </div>

          <div className="media-row">
            <div className="media-col media-col-audio">
              <div className="reference-head">
                <div>
                  <strong>参考音频</strong>
                  <span>
                    {audioCap
                      ? isSeedance25
                        ? `最多 ${audioCap} 段，WAV/MP3，每段 2–30 秒、合计 ≤30 秒；2.5 可只传音频，无需搭配图片/视频`
                        : `最多 ${audioCap} 段，WAV/MP3，每段 2–15 秒、合计 ≤15 秒；2.0 必须搭配参考图或参考视频`
                      : '当前模型不支持参考音频'}
                  </span>
                </div>
                <button
                  className="secondary"
                  onClick={selectAudios}
                  disabled={busy || !audioCap || audios.length >= audioCap}
                >
                  上传音频
                </button>
              </div>
              <div className="reference-grid media-grid">
                {audios.map((item, index) => (
                  <div className="reference-item" key={item.reference_id} title={item.filename}>
                    <span>音频{index + 1}</span>
                    <small className="reference-name">{item.filename}</small>
                    <button onClick={() => askRemove('音频', index)}>移除</button>
                    {removeHint?.id === item.reference_id && <em className="item-error">{removeHint.text}</em>}
                  </div>
                ))}
                {audios.length === 0 && <div className="empty-reference">{audioCap ? '尚未上传参考音频' : '不可用'}</div>}
              </div>
            </div>

            <div className="media-col media-col-video">
              <div className="reference-head">
                <div>
                  <strong>参考视频</strong>
                  <span>
                    {videoCap
                      ? `最多 ${videoCap} 个，单条 ≤${isSeedance25 ? 30 : 15} 秒、总时长 ≤${isSeedance25 ? 30 : 15} 秒，像素不低于 480P`
                      : '当前模型不支持参考视频'}
                  </span>
                </div>
                <button
                  className="secondary"
                  onClick={selectVideos}
                  disabled={busy || !videoCap || videos.length >= videoCap}
                >
                  上传视频
                </button>
              </div>
              <div className="reference-grid media-grid">
                {videos.map((item, index) => (
                  <div className="reference-item" key={item.reference_id} title={item.filename}>
                    <span>视频{index + 1}</span>
                    <small className="reference-name">{item.filename}</small>
                    <button onClick={() => askRemove('视频', index)}>移除</button>
                    {removeHint?.id === item.reference_id && <em className="item-error">{removeHint.text}</em>}
                  </div>
                ))}
                {videos.length === 0 && <div className="empty-reference">{videoCap ? '尚未上传参考视频' : '不可用'}</div>}
              </div>
            </div>
          </div>

          <div className="field">
            <div className="field-head">
              <span>画面描述</span>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setPromptDraft(prompt)
                  setExpandedPrompt(true)
                }}
              >
                放大编辑
              </button>
            </div>
            <PromptEditor
              value={prompt}
              onChange={setPrompt}
              references={references}
              videos={videos}
              audios={audios}
            />
            <div className="prompt-foot">
              <span className="field-hint">
                参考素材按上传顺序编号：输入 @ 直接选择，或写「图片1 / 视频1 / 音频1」。图片会显示缩略图，提交时自动转成 @图片1。
              </span>
              <span className={`prompt-count${prompt.length > promptLimit ? ' over' : ''}`}>
                {prompt.length}/{promptLimit}
              </span>
            </div>
          </div>

          {reuseId && (
            <div className="notice">
              正在复用任务 #{reuseNo}：可直接改提示词和素材，点「生成」会覆盖这条任务（编号不变）
              <strong className="message-warn">{DOWNLOAD_HINT}</strong>
              <button className="link-button" onClick={() => setReuseId('')}>取消复用</button>
            </div>
          )}
          {message && <div className="message"><MessageText text={message} /></div>}
          <button
            className={`primary submit${busy ? ' is-busy' : ''}${submitCooldown > 0 ? ' is-cooldown' : ''}`}
            onClick={submit}
            disabled={busy || !model || submitCooldown > 0}
          >
            {busy
              ? '正在提交，请稍候…'
              : submitCooldown > 0
                ? `已提交 ✓ ${submitCooldown} 秒后可再次提交`
                : reuseId ? `生成（覆盖任务 #${reuseNo}）` : '提交生成'}
          </button>
        </div>

        <aside className="card side-tasks">
          <div className="side-tasks-head">
            <div>
              <strong>任务记录</strong>
              <span>提交后可在这里直接看进度</span>
            </div>
            <button className="link-button" onClick={onOpenTasks}>查看全部</button>
          </div>
          <div className="side-task-list">
            {sideTasks.length === 0 && <div className="side-task-empty">还没有任务，先提交一条试试</div>}
            {sideTasks.map((task) => (
              <article
                className="side-task"
                key={task.id}
                onClick={() => setSideDetail(task)}
                title="点击查看任务详情"
              >
                <div className="side-task-top">
                  <span className="task-no">#{taskNumbers[task.id]}</span>
                  <span className={`status status-${task.status}`}>{STATUS_TEXT[task.status]}</span>
                </div>
                <div className="side-task-model">{task.model}</div>
                <p className="side-task-prompt">{task.prompt}</p>
                <div className="side-task-meta">
                  {task.duration}s · {task.aspect_ratio} · {shortTime(task.created_at)}
                </div>
                <div className="side-task-actions" onClick={(event) => event.stopPropagation()}>
                  {task.status === 'succeeded' && (
                    <>
                      <button
                        className="secondary side-task-btn"
                        onClick={() => previewSideTask(task.id)}
                        disabled={sidePreviewing === task.id}
                      >
                        {sidePreviewing === task.id ? '加载中…' : '预览'}
                      </button>
                      {downloaded[task.id] ? (
                        <button
                          className="secondary side-task-btn"
                          onClick={() => window.video2.app.showInFolder(downloaded[task.id])}
                        >
                          {isMobileClient() ? '打开视频' : '打开文件夹'}
                        </button>
                      ) : (
                        <button
                          className="secondary side-task-btn"
                          onClick={() => downloadSideTask(task.id)}
                          disabled={sideDownloading === task.id}
                        >
                          {sideDownloading === task.id ? '下载中…' : '下载'}
                        </button>
                      )}
                    </>
                  )}
                  {task.status === 'failed' && task.provider_task_id && (
                    <button className="secondary side-task-btn" onClick={onOpenTasks}>去手动捞回</button>
                  )}
                  <button className="secondary side-task-btn" onClick={() => setSideDetail(task)}>
                    详情
                  </button>
                  <button
                    className="secondary side-task-btn"
                    onClick={() => onReuse(task, taskNumbers[task.id])}
                    title="把提示词和素材填回创作页，提交会覆盖这条任务并重新排队，编号不变"
                  >
                    复用
                  </button>
                </div>
              </article>
            ))}
          </div>
        </aside>
      </div>

      {sideDetail && (
        <div
          className="preview-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSideDetail(null)
          }}
        >
          <div className="preview-dialog detail-dialog">
            <div className="preview-head">
              <strong>任务 #{taskNumbers[sideDetail.id]} 详情</strong>
              <button className="secondary" onClick={() => setSideDetail(null)}>关闭</button>
            </div>
            {sideDetail.error && <TaskErrorBlock message={sideDetail.error} />}
            <div className="detail-grid">
              <span>状态</span><strong>{STATUS_TEXT[sideDetail.status]}</strong>
              <span>模型</span><strong>{sideDetail.model}</strong>
              <span>时长/比例</span>
              <strong>{sideDetail.duration}s · {sideDetail.aspect_ratio} · {sideDetail.resolution}</strong>
              <span>供应商</span><strong>{sideDetail.provider_name || '—'}</strong>
              <span>创建时间</span><strong>{sideDetail.created_at}</strong>
              <span>上游任务</span><div><code>{sideDetail.provider_task_id || '—'}</code></div>
            </div>
            <label className="field">
              <span>提示词</span>
              <textarea className="detail-prompt" value={sideDetail.prompt} readOnly rows={12} />
            </label>
          </div>
        </div>
      )}

      {expandedPrompt && (
        <div
          className="preview-overlay prompt-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setExpandedPrompt(false)
          }}
        >
          <div className="preview-dialog prompt-dialog">
            <div className="preview-head">
              <strong>画面描述</strong>
              <div className="prompt-dialog-actions">
                <button className="secondary" onClick={() => setExpandedPrompt(false)}>取消</button>
                <button
                  className="primary"
                  onClick={() => {
                    setPrompt(promptDraft)
                    setExpandedPrompt(false)
                  }}
                >
                  完成
                </button>
              </div>
            </div>
            <PromptEditor
              value={promptDraft}
              onChange={setPromptDraft}
              references={references}
              videos={videos}
              audios={audios}
              mentionBelow
            />
            <div className="prompt-foot">
              <span className="field-hint">
                输入 @ 可插入参考素材；点「完成」写回创作页，点「取消」保留原来的提示词。
              </span>
              <span className={`prompt-count${promptDraft.length > promptLimit ? ' over' : ''}`}>
                {promptDraft.length}/{promptLimit}
              </span>
            </div>
          </div>
        </div>
      )}

      {pendingRemove && (
        <div
          className="preview-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingRemove(null)
          }}
        >
          <div className="preview-dialog remove-dialog">
            <div className="preview-head">
              <strong>移除{pendingRemove.kind}</strong>
            </div>
            <p className="remove-text">
              确定移除「{pendingRemove.name}」吗？删除后{pendingRemove.kind}编号会往前挪，提示词里已经引用的位置会自动改号。
            </p>
            <div className="remove-actions">
              <button className="secondary" onClick={() => setPendingRemove(null)}>取消</button>
              <button className="primary" onClick={confirmRemove}>确认移除</button>
            </div>
          </div>
        </div>
      )}

      {sidePreview && (
        <div className="preview-overlay" onClick={() => setSidePreview(null)}>
          <div className="preview-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="preview-head">
              <strong>视频预览</strong>
              <button className="secondary" onClick={() => setSidePreview(null)}>关闭</button>
            </div>
            <video src={sidePreview.url} controls autoPlay playsInline />
            <small>{sidePreview.taskId}</small>
          </div>
        </div>
      )}
    </section>
  )
}

export function TasksPage({
  downloaded,
  onDownloaded,
  onReuse,
  active = true,
}: {
  downloaded: Record<string, string>
  onDownloaded: (taskId: string, path: string) => void
  onReuse: (task: VideoTask, number: number) => void
  active?: boolean
}) {
  const [tasks, setTasks] = useState<VideoTask[]>([])
  const taskNo = taskNumberMap(tasks)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [previewing, setPreviewing] = useState('')
  const [preview, setPreview] = useState<{ taskId: string; url: string } | null>(null)
  const [detailTask, setDetailTask] = useState<VideoTask | null>(null)
  const [recovering, setRecovering] = useState('')
  const [downloading, setDownloading] = useState('')
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [thumbsBusy, setThumbsBusy] = useState(false)

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url)
    }
  }, [preview])

  async function load(silent = false) {
    if (!silent) setLoading(true)
    try {
      const result = await window.video2.api.tasks()
      setTasks(result.tasks)
      setDetailTask((current) => current
        ? result.tasks.find((task: VideoTask) => task.id === current.id) || current
        : null)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // 页面常驻挂载：切走时停止轮询但保留筛选和列表状态，切回立即刷新。
  useEffect(() => {
    if (!active) return
    void load()
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [active])

  async function download(taskId: string) {
    if (downloading === taskId) return
    setDownloading(taskId)
    setMessage(isMobileClient() ? '正在准备视频，请稍候…' : '正在下载视频…')
    try {
      const path = await window.video2.api.downloadTask(taskId)
      onDownloaded(taskId, path)
      setMessage(`已下载：${path}`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setDownloading('')
    }
  }

  async function recover(taskId: string, refreshUrl = false) {
    setRecovering(taskId)
    setMessage('')
    try {
      const result = await window.video2.api.recoverTask(taskId, refreshUrl)
      setDetailTask(result.task)
      await load()
      if (result.status === 'succeeded') {
        setMessage(
          result.recovered
            ? '上游任务已完成，成片已捞回'
            : refreshUrl ? '视频地址已刷新' : '视频地址已获取',
        )
      }
      else if (result.status === 'failed') setMessage('上游任务确认失败')
      else setMessage(`上游任务仍在 ${result.status}，请稍后再核对`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setRecovering('')
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      setMessage(`${label}已复制`)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function openVideoUrl(url: string) {
    try {
      await window.video2.app.openExternal(url)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function loadThumbnails() {
    const targets = tasks.filter((task) => task.status === 'succeeded').slice(0, 6)
    if (targets.length === 0) {
      setMessage('暂无可生成缩略图的成片')
      return
    }
    setThumbsBusy(true)
    setMessage('正在读取最近成片首帧…')
    try {
      const created: Record<string, string> = {}
      for (const task of targets) {
        if (thumbs[task.id]) continue
        try {
          const bytes = await window.video2.api.previewTask(task.id)
          created[task.id] = await createVideoThumbnail(bytes)
          setThumbs((current) => ({ ...current, [task.id]: created[task.id] }))
        } catch {
          // 单条失败不影响其它成片。
        }
      }
      setMessage(`缩略图已加载 ${Object.keys(created).length} 条`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setThumbsBusy(false)
    }
  }

  async function showPreview(taskId: string) {
    setPreviewing(taskId)
    setMessage('')
    try {
      const bytes = await window.video2.api.previewTask(taskId)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      setPreview({ taskId, url })
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setPreviewing('')
    }
  }

  function closePreview() {
    setPreview(null)
  }

  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h1>任务记录</h1>
          <p>查看生成状态、失败原因和下载成片。</p>
        </div>
        <button className="secondary" onClick={() => load()} disabled={loading}>{loading ? '刷新中…' : '刷新'}</button>
      </div>
      {message && <div className="message"><MessageText text={message} /></div>}

      {!isMobileClient() && tasks.some((task) => task.status === 'succeeded') && (
        <div className="gallery card">
          <div className="gallery-head">
            <div>
              <strong>最近成片</strong>
              <span>最多加载最近 6 条视频的首帧缩略图</span>
            </div>
            <button className="secondary" onClick={loadThumbnails} disabled={thumbsBusy}>
              {thumbsBusy ? '读取中…' : '加载缩略图'}
            </button>
          </div>
          <div className="thumb-grid">
            {tasks.filter((task) => task.status === 'succeeded').slice(0, 6).map((task) => (
              <button className="thumb-card" key={task.id} onClick={() => showPreview(task.id)}>
                {thumbs[task.id]
                  ? <img src={thumbs[task.id]} alt={task.model} />
                  : <div className="thumb-placeholder">点击加载缩略图</div>}
                <span>{task.model}</span>
                <small>{task.duration}s · {task.aspect_ratio}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="task-list">
        {tasks.map((task) => (
          <article
            className="card task-card"
            key={task.id}
            onClick={() => setDetailTask(task)}
            title="点击查看任务详情"
          >
            <div className="task-top">
              <div className="task-title">
                <span className="task-no">#{taskNo[task.id]}</span>
                <strong>{task.model}</strong>
              </div>
              <span className={`status status-${task.status}`}>{STATUS_TEXT[task.status]}</span>
            </div>
            <p>{task.prompt}</p>
            <div className="task-meta">
              <span>{task.duration}s</span>
              <span>{task.aspect_ratio}</span>
              <span>{task.resolution}</span>
              <span>{task.reference_ids.length} 张参考图</span>
              {task.reference_video_ids?.length > 0 && <span>{task.reference_video_ids.length} 个参考视频</span>}
              {task.reference_audio_ids?.length > 0 && <span>{task.reference_audio_ids.length} 段参考音频</span>}
              {Number(task.total_tokens || 0) > 0 && <span>{task.total_tokens} tokens</span>}
              {Number(task.total_seconds || 0) > 0 && <span>计费 {Number(task.total_seconds).toFixed(1)} 秒</span>}
              {task.cost_estimate != null && <span>约 {cny(Number(task.cost_estimate))}</span>}
              {Number(task.attempts || 0) > 1 && <span>第 {task.attempts} 次尝试</span>}
            </div>
            {task.error && <div className="error">{task.error}</div>}
            <div className="task-actions" onClick={(event) => event.stopPropagation()}>
              <button className="secondary" onClick={() => setDetailTask(task)}>详情</button>
              {task.status === 'failed' && task.provider_task_id && (
                <button className="secondary" onClick={() => recover(task.id)} disabled={recovering === task.id}>
                  {recovering === task.id ? '捞回中…' : '手动捞回'}
                </button>
              )}
              <button
                className="secondary"
                onClick={() => onReuse(task, taskNo[task.id])}
                title="把提示词和素材填回创作页，提交会覆盖这条任务并重新排队，编号不变"
              >
                复用
              </button>
              {task.status === 'succeeded' && (
                <>
                  <button className="secondary" onClick={() => showPreview(task.id)} disabled={previewing === task.id}>
                    {previewing === task.id ? '加载中…' : '预览'}
                  </button>
                  <button
                    className={`primary${downloading === task.id ? ' is-busy' : ''}`}
                    onClick={() => download(task.id)}
                    disabled={downloading === task.id}
                  >
                    {downloading === task.id ? '下载中…' : '下载视频'}
                  </button>
                  {task.video_url && !videoUrlExpired(task.video_url) && (
                    <button
                      className="secondary"
                      onClick={() => openVideoUrl(task.video_url!)}
                      title="上游临时签名地址，通常 24 小时有效"
                    >
                      视频地址
                    </button>
                  )}
                  {downloaded[task.id] && (
                    <button
                      className="secondary"
                      onClick={() => window.video2.app.showInFolder(downloaded[task.id])}
                    >
                      {isMobileClient() ? '打开视频' : '打开文件夹'}
                    </button>
                  )}
                </>
              )}
            </div>
          </article>
        ))}
        {tasks.length === 0 && <div className="card empty">暂无任务</div>}
      </div>

      {preview && (
        <div className="preview-overlay" onClick={closePreview}>
          <div className="preview-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="preview-head">
              <strong>视频预览</strong>
              <button className="secondary" onClick={closePreview}>关闭</button>
            </div>
            <video src={preview.url} controls autoPlay playsInline />
            <small>{preview.taskId}</small>
          </div>
        </div>
      )}

      {detailTask && (
        <div className="preview-overlay" onClick={() => setDetailTask(null)}>
          <div className="preview-dialog detail-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="preview-head">
              <strong>任务详情</strong>
              <button className="secondary" onClick={() => setDetailTask(null)}>关闭</button>
            </div>
            {detailTask.error && <TaskErrorBlock message={detailTask.error} />}
            <div className="detail-grid">
              <span>任务 ID</span>
              <div><code>{detailTask.id}</code><button className="link-button" onClick={() => copyText(detailTask.id, '任务 ID')}>复制</button></div>
              <span>状态</span><strong>{STATUS_TEXT[detailTask.status]}</strong>
              <span>模型</span><strong>{detailTask.model}</strong>
              <span>供应商</span><strong>{detailTask.provider_name || '—'}</strong>
              <span>创建时间</span><strong>{detailTask.created_at}</strong>
              <span>开始时间</span><strong>{detailTask.started_at || '—'}</strong>
              <span>结束时间</span><strong>{detailTask.finished_at || '—'}</strong>
              <span>尝试次数</span><strong>{detailTask.attempts || 0}</strong>
              <span>上游任务 ID</span>
              <div>
                <code>{detailTask.provider_task_id || '—'}</code>
                {detailTask.provider_task_id && <button className="link-button" onClick={() => copyText(detailTask.provider_task_id!, '上游任务 ID')}>复制</button>}
              </div>
              <span>服务端缓存</span>
              <div>
                <code>{detailTask.output_path || '—'}</code>
                {detailTask.output_path && <button className="link-button" onClick={() => copyText(detailTask.output_path!, '缓存路径')}>复制</button>}
              </div>
              <span>视频地址</span>
              <div>
                <code>{detailTask.video_url || '—'}</code>
                {detailTask.video_url && (
                  <>
                    <button className="link-button" onClick={() => copyText(detailTask.video_url!, '视频地址')}>复制</button>
                    {videoUrlExpired(detailTask.video_url)
                      ? <span className="expired-label">已过期</span>
                      : <button className="link-button" onClick={() => openVideoUrl(detailTask.video_url!)}>打开</button>}
                  </>
                )}
              </div>
            </div>
            <div className="path-hint" style={{ marginTop: 0 }}>
              服务端缓存用于预览和下载；点击“下载视频”后保存到设置中的输出目录。
            </div>
            {detailTask.video_url && (
              <div className="path-hint" style={{ marginTop: 0 }}>
                视频地址是上游临时签名地址，通常 24 小时有效；过期后请使用本地预览或下载，缓存不受影响。
              </div>
            )}
            {detailTask.status === 'failed' && !detailTask.provider_task_id && (
              <div className="path-hint" style={{ marginTop: 0 }}>
                该任务没有上游任务 ID，无法手动捞回；可以直接重试。
              </div>
            )}
            {detailTask.provider_task_id && (detailTask.status === 'failed' || !detailTask.video_url) && (
              <div className="actions">
                <button className="secondary" onClick={() => recover(detailTask.id)} disabled={recovering === detailTask.id}>
                  {recovering === detailTask.id
                    ? '捞回中…'
                    : detailTask.status === 'failed' ? '手动捞回' : '获取视频地址'}
                </button>
              </div>
            )}
            <label className="field">
              <span>提示词</span>
              <textarea className="detail-prompt" value={detailTask.prompt} readOnly rows={4} />
            </label>
            <div className="detail-usage">
              <span>usage</span>
              <pre>{JSON.stringify(detailTask.usage || {}, null, 2)}</pre>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

export function SettingsPage({ onModelsChanged }: { onModelsChanged?: () => void }) {
  const [settings, setSettings] = useState<ClientSettings>({ serverUrl: '', accessToken: '', downloadDir: '' })
  const [providers, setProviders] = useState<ProviderProfile[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [relayBaseUrl, setRelayBaseUrl] = useState('')
  const [relayApiKey, setRelayApiKey] = useState('')
  const [providerName, setProviderName] = useState('')
  const [providerType, setProviderType] = useState<'newapi' | 'generic'>('newapi')
  const [relayModels, setRelayModels] = useState<string[]>([])
  const [modelCandidates, setModelCandidates] = useState<RelayModel[]>([])
  const [selectedModels, setSelectedModels] = useState<string[]>([])
  const [logPath, setLogPath] = useState('')
  const [clientMessage, setClientMessage] = useState('')
  const [relayMessage, setRelayMessage] = useState('')
  const [workerConcurrency, setWorkerConcurrency] = useState(3)
  const [workerMax, setWorkerMax] = useState(10)
  const [workerMessage, setWorkerMessage] = useState('')
  const [busy, setBusy] = useState(false)

  const editingProvider = editingId ? providers.find((item) => item.id === editingId) || null : null
  const activeProvider = providers.find((item) => item.active)
  const {
    result: relayBalance,
    loading: balanceLoading,
    refresh: refreshBalance,
  } = useRelayBalance(
    Boolean(activeProvider?.default_relay),
    activeProvider?.id || '',
    activeProvider?.base_url || '',
  )

  function applyProvider(provider: ProviderProfile | null) {
    setEditingId(provider?.id || null)
    setRelayBaseUrl(provider?.base_url || DEFAULT_PROVIDER_BASE_URL)
    setRelayApiKey('')
    setProviderName(provider?.provider_name || '卧龙AI')
    setProviderType(provider?.provider_type || 'newapi')
    const models = provider?.model_ids || []
    setRelayModels(models)
    setSelectedModels(models)
    setModelCandidates([])
  }

  async function loadProviders(preferredId?: string) {
    const result = await window.video2.api.providers()
    setProviders(result.providers)
    const target = result.providers.find((item) => item.id === preferredId)
      || result.providers.find((item) => item.active)
      || result.providers[0]
      || null
    applyProvider(target)
    return result
  }

  useEffect(() => {
    window.video2.app.logPath().then(setLogPath).catch(() => undefined)
    window.video2.settings.get()
      .then(async (saved) => {
        setSettings(saved)
        if (saved.accessToken) {
          await loadProviders()
          await loadWorkerSettings()
        }
      })
      .catch((error) => setClientMessage(errorText(error)))
  }, [])

  async function loadWorkerSettings() {
    try {
      const result = await window.video2.api.workerSettings()
      setWorkerConcurrency(result.concurrency)
      setWorkerMax(result.max)
    } catch (error) {
      setWorkerMessage(errorText(error))
    }
  }

  async function changeWorkerConcurrency(value: number) {
    setBusy(true)
    setWorkerMessage('')
    try {
      const result = await window.video2.api.saveWorkerSettings(value)
      setWorkerConcurrency(result.concurrency)
      setWorkerMessage(`已改成 ${result.concurrency} 个任务同时执行`)
    } catch (error) {
      setWorkerMessage(errorText(error))
      await loadWorkerSettings()
    } finally {
      setBusy(false)
    }
  }

  async function persistClient() {
    const saved = await window.video2.settings.save(settings)
    setSettings(saved)
    return saved
  }

  async function save() {
    setBusy(true)
    setClientMessage('')
    try {
      const saved = await persistClient()
      if (saved.accessToken) await loadProviders(editingId || undefined)
      setClientMessage('客户端连接设置已保存')
    } catch (error) {
      setClientMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function test() {
    setBusy(true)
    setClientMessage('')
    try {
      await persistClient()
      const [result, appVersion] = await Promise.all([
        window.video2.api.health(),
        window.video2.app.version(),
      ])
      const serverCore = result.version.split('.').slice(0, 2).join('.')
      const clientCore = appVersion.split('.').slice(0, 2).join('.')
      if (serverCore !== clientCore) {
        setClientMessage(`版本不兼容：客户端 v${appVersion}，服务端 v${result.version}`)
      } else {
        setClientMessage(`Lite 服务连接成功：${result.status} / v${result.version}`)
      }
    } catch (error) {
      setClientMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function resetToken() {
    if (!window.confirm('会生成新的本地令牌并重启内置后端，正在跑的任务不受影响。继续吗？')) return
    setBusy(true)
    setClientMessage('')
    try {
      const result = await window.video2.settings.resetAccessToken()
      const saved = await window.video2.settings.get()
      setSettings(saved)
      if (result.restarted) {
        setClientMessage('本地令牌已重置，内置后端已重启，可以正常使用了')
        await loadProviders().catch(() => undefined)
      } else {
        setClientMessage('本地令牌已重置，请手动重启后端后再使用')
      }
    } catch (error) {
      setClientMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveProvider(silent = false): Promise<ProviderProfile | null> {
    if (!silent) setRelayMessage('')
    const cleanBase = relayBaseUrl.trim()
    if (!cleanBase) {
      if (!silent) setRelayMessage('请先填写供应商地址，例如 https://api.xxx.com，再保存')
      return null
    }
    if (!editingId && !relayApiKey.trim()) {
      if (!silent) setRelayMessage('请先填写这个供应商的 API Key，再保存')
      return null
    }
    setBusy(true)
    try {
      await persistClient()
      const payload = {
        base_url: cleanBase,
        api_key: relayApiKey.trim(),
        model_ids: selectedModels,
        ref_mode: editingProvider?.ref_mode || 'multi',
        provider_name: providerName,
        provider_type: providerType,
      }
      const result = editingId
        ? await window.video2.api.updateProvider(editingId, payload)
        : await window.video2.api.createProvider({ ...payload, activate: true })
      setProviders(result.providers)
      const target = result.provider
        || result.providers.find((item) => item.id === editingId)
        || null
      applyProvider(target)
      if (!silent) {
        setRelayMessage(editingId ? '供应商配置已保存' : '供应商已添加并设为当前启用')
      }
      return target
    } catch (error) {
      setRelayMessage(errorText(error))
      return null
    } finally {
      setBusy(false)
    }
  }

  async function testRelay() {
    setBusy(true)
    setRelayMessage('')
    try {
      if (!editingId && !relayApiKey.trim()) throw new Error('请先填写供应商 API Key')
      await persistClient()
      const result = editingId
        ? await window.video2.api.testProvider(editingId, { base_url: relayBaseUrl, api_key: relayApiKey })
        : await window.video2.api.testRelay({ base_url: relayBaseUrl, api_key: relayApiKey })
      setRelayMessage(result.message)
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function syncModels() {
    setBusy(true)
    setRelayMessage('')
    try {
      if (!relayBaseUrl.trim()) throw new Error('请先填写供应商地址')
      await persistClient()
      const saved = await saveProvider(true)
      if (!saved) return
      const result = await window.video2.api.syncProviderModels(saved.id)
      const candidates = result.video_models
      setModelCandidates(candidates)
      setSelectedModels(candidates.map((item) => item.id).filter((id) => saved.model_ids.includes(id)))
      setRelayModels(saved.model_ids)
      setRelayMessage(`拉取到 ${candidates.length} 个视频模型，请勾选后保存`)
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveSelectedModels() {
    if (!editingId) {
      setRelayMessage('请先保存供应商')
      return
    }
    if (selectedModels.length === 0) {
      setRelayMessage('请至少勾选一个视频模型')
      return
    }
    setBusy(true)
    setRelayMessage('')
    try {
      const result = await window.video2.api.updateProvider(editingId, { model_ids: selectedModels })
      setProviders(result.providers)
      const target = result.provider || result.providers.find((item) => item.id === editingId) || null
      applyProvider(target)
      setRelayMessage(`已为该供应商启用 ${selectedModels.length} 个视频模型`)
      onModelsChanged?.()
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function activateProvider(providerId: string) {
    setBusy(true)
    setRelayMessage('')
    try {
      const result = await window.video2.api.activateProvider(providerId)
      await loadProviders(providerId)
      const name = result.provider?.provider_name || '供应商'
      setRelayMessage(`已启用：${name}`)
      onModelsChanged?.()
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function removeProvider(providerId: string) {
    if (!window.confirm('删除这个供应商配置？供应商 Key 也会一并删除。')) return
    setBusy(true)
    setRelayMessage('')
    try {
      const result = await window.video2.api.deleteProvider(providerId)
      setProviders(result.providers)
      const target = result.providers.find((item) => item.active) || result.providers[0] || null
      applyProvider(target)
      setRelayMessage('供应商已删除')
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  function startNewProvider() {
    applyProvider(null)
    // 多数客户只是换一家的 Key，地址沿用当前启用的那个，没有就用官方默认。
    setRelayBaseUrl(activeProvider?.base_url || DEFAULT_PROVIDER_BASE_URL)
    setRelayMessage('')
  }

  function toggleModel(modelId: string) {
    setSelectedModels((current) => current.includes(modelId)
      ? current.filter((item) => item !== modelId)
      : [...current, modelId])
  }

  async function chooseDir() {
    const path = await window.video2.settings.selectDownloadDir()
    if (path) setSettings((current) => ({ ...current, downloadDir: path }))
  }

  // 安卓端没有本地 Lite 后端，隐藏后端地址/令牌/输出目录卡片，只保留供应商、并发与缓存。
  const isMobileApp = isMobileClient()
  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>{isMobileApp ? '配置供应商、并发任务与缓存。' : '配置 Lite 服务、供应商和下载目录。'}</p>
        </div>
      </div>

      <div className="settings-stack">
        {!isMobileApp && (
        <div className="card form-card">
          <div className="section-title">
            <strong>本地后端（Lite 服务）</strong>
            <span>普通使用无需修改，启动脚本会自动填入令牌</span>
          </div>
          <label className="field">
            <span>后端服务地址</span>
            <input value={settings.serverUrl} onChange={(event) => setSettings({ ...settings, serverUrl: event.target.value })} />
          </label>
          <label className="field">
            <span>访问令牌</span>
            <input type="password" value={settings.accessToken} onChange={(event) => setSettings({ ...settings, accessToken: event.target.value })} />
          </label>
          <div className="path-hint">遇到「访问令牌无效」时点下面的「重置本地令牌」，会自动换新令牌并重启内置后端。</div>
          <label className="field">
            <span>输出目录</span>
            <div className="inline-actions">
              <input value={settings.downloadDir} onChange={(event) => setSettings({ ...settings, downloadDir: event.target.value })} />
              <button className="secondary" onClick={chooseDir}>选择</button>
            </div>
          </label>
          <div className="path-hint">视频会保存到：输出目录\日期\任务ID\任务ID.mp4</div>
          <div className="actions">
            <button className="secondary" onClick={test} disabled={busy}>测试 Lite 连接</button>
            <button className="secondary" onClick={resetToken} disabled={busy}>重置本地令牌</button>
            <button className="primary" onClick={save} disabled={busy}>保存客户端设置</button>
          </div>
          {clientMessage && <div className="message">{clientMessage}</div>}
        </div>
        )}

        <div className="card form-card">
          <div className="section-title">
            <strong>并发任务数</strong>
            <span>同时执行的视频任务，超出的自动排队</span>
          </div>
          <label className="field">
            <span>同时执行</span>
            <select
              value={workerConcurrency}
              onChange={(event) => void changeWorkerConcurrency(Number(event.target.value))}
              disabled={busy}
            >
              {Array.from({ length: workerMax }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>{value} 个任务</option>
              ))}
            </select>
          </label>
          <div className="path-hint">
            提交后由空闲并发位立即发给上游，不再按顺序一个个等。调小后正在执行的任务会跑完，新任务等出空位再发。
          </div>
          {workerMessage && <div className="message">{workerMessage}</div>}
        </div>

        <div className="card form-card">
          <div className="section-title">
            <strong>供应商</strong>
            <span>可保存多个，生成时使用“当前启用”的供应商</span>
          </div>
          <div className="provider-list">
            {providers.length === 0 && (
              <div className="empty provider-empty">还没有供应商，点击下方“添加供应商”开始配置。</div>
            )}
            {providers.map((provider) => (
              <div className={`provider-row ${provider.active ? 'active' : ''}`} key={provider.id}>
                <div className="provider-main">
                  <strong>
                    {provider.provider_name}
                    {provider.active && <span className="provider-badge">当前启用</span>}
                  </strong>
                  <small>
                    {provider.provider_type === 'newapi'
                      ? provider.default_relay ? '卧龙AI默认' : '自定义供应商'
                      : '通用兼容'}
                    {' · '}
                    {provider.base_url}
                  </small>
                  <small>
                    {provider.has_api_key ? `Key 已保存（${provider.api_key_masked}）` : 'Key 未保存'}
                    {' · '}
                    {provider.model_ids.length} 个视频模型
                  </small>
                  {provider.active && provider.default_relay && (
                    <small className={`balance-text${relayBalance?.ok ? '' : ' balance-text-muted'}`}>
                      余额：{balanceText(relayBalance, balanceLoading)}
                      <button className="link-button" onClick={refreshBalance} disabled={balanceLoading}>
                        {balanceLoading ? '刷新中…' : '刷新'}
                      </button>
                    </small>
                  )}
                </div>
                <div className="provider-actions">
                  {!provider.active && (
                    <button className="secondary" onClick={() => activateProvider(provider.id)} disabled={busy}>
                      启用
                    </button>
                  )}
                  <button
                    className="secondary"
                    onClick={() => {
                      applyProvider(provider)
                      setRelayMessage('')
                    }}
                    disabled={busy}
                  >
                    编辑
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="actions">
            <button className="primary" onClick={startNewProvider} disabled={busy}>添加供应商</button>
          </div>
        </div>

        <div className="card form-card">
          <div className="section-title">
            <strong>{editingId ? `编辑供应商：${providerName || editingProvider?.provider_name || '未命名'}` : '新增供应商'}</strong>
            <span>{editingProvider?.active ? '当前启用' : editingId ? '保存后不会自动启用' : '保存后自动启用'}</span>
          </div>
          <label className="field">
            <span>供应商名称</span>
            <input value={providerName} onChange={(event) => setProviderName(event.target.value)} placeholder="卧龙AI" />
          </label>
          <label className="field">
            <span>供应商类型</span>
            <select value={providerType} onChange={(event) => setProviderType(event.target.value as 'newapi' | 'generic')}>
              <option value="newapi">卧龙AI默认</option>
              <option value="generic">通用兼容（仅模型列表和视频提交）</option>
            </select>
          </label>
          <label className="field">
            <span>供应商地址</span>
            <input value={relayBaseUrl} onChange={(event) => setRelayBaseUrl(event.target.value)} placeholder="https://relay.example.com 或 https://relay.example.com/v1" />
          </label>
          <div className="path-hint">
            可以填写根地址或带 /v1 的地址。通用兼容仅支持 OpenAI/NewAPI 风格模型列表和视频提交；其它协议需要修改服务端 generators 适配层。
          </div>
          <label className="field">
            <span>供应商 API Key</span>
            <input
              type="password"
              value={relayApiKey}
              onChange={(event) => setRelayApiKey(event.target.value)}
              placeholder={editingProvider?.api_key_masked ? `已保存：${editingProvider.api_key_masked}，留空则保持不变` : 'sk-t-...'}
            />
          </label>
          <div className="model-note">
            <span>该供应商已启用模型</span>
            <strong>{relayModels.length ? `${relayModels.length} 个视频模型` : '尚未保存模型'}</strong>
          </div>
          {relayModels.length > 0 && (
            <div className="model-chips">
              {relayModels.slice(0, 16).map((item) => <span key={item}>{item}</span>)}
            </div>
          )}
          <div className="notice">
            Key 只保存在服务端，客户端不会读取明文。多供应商可以分别保存地址和 Key，但同一时间只有一个处于“当前启用”状态。
          </div>
          <div className="actions">
            <button className="primary" onClick={() => saveProvider()} disabled={busy}>
              {editingId ? '保存修改' : '保存并启用'}
            </button>
            <button className="secondary" onClick={testRelay} disabled={busy || !relayBaseUrl}>测试连接</button>
            <button className="secondary" onClick={syncModels} disabled={busy || !relayBaseUrl}>拉取模型</button>
            {editingId && (
              <button className="secondary" onClick={() => removeProvider(editingId)} disabled={busy}>删除供应商</button>
            )}
          </div>
          {relayMessage && <div className="message">{relayMessage}</div>}

          {modelCandidates.length > 0 && (
            <div className="model-picker">
              <div className="model-picker-head">
                <div>
                  <strong>选择要启用的模型</strong>
                  <span>价格仅供参考，成功率来自最近任务</span>
                </div>
                <div>
                  <span>已选 {selectedModels.length} / {modelCandidates.length}</span>
                  <button className="link-button" onClick={() => setSelectedModels(modelCandidates.map((item) => item.id))}>全选</button>
                  <button className="link-button" onClick={() => setSelectedModels([])}>清空</button>
                </div>
              </div>
              <div className="model-options">
                {modelCandidates.map((item) => (
                  <label className="model-option" key={item.id}>
                    <input
                      type="checkbox"
                      checked={selectedModels.includes(item.id)}
                      onChange={() => toggleModel(item.id)}
                    />
                    <div className="model-option-text">
                      <span>{item.id}</span>
                      <small>
                        {item.pricing?.label ? `参考价 ${item.pricing.label}` : '价格未知'}
                        {' · '}
                        {modelStatsText(item.stats)}
                        {modelTagsText(item)}
                      </small>
                    </div>
                  </label>
                ))}
              </div>
              <div className="actions">
                <button className="primary" onClick={saveSelectedModels} disabled={busy || selectedModels.length === 0}>
                  保存所选模型（{selectedModels.length}）
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="card form-card">
          <div className="section-title">
            <strong>运行日志</strong>
            <span>{isMobileClient() ? '可导出为文本文件保存或分享' : '报错时会自动写入文件'}</span>
          </div>
          <label className="field">
            <span>客户端日志</span>
            <input value={logPath} readOnly />
          </label>
          <div className="actions">
            <button className="secondary" onClick={() => window.video2.app.openLogs()}>
              {isMobileClient() ? '导出/分享日志' : '打开日志目录'}
            </button>
            <button
              className="secondary"
              onClick={async () => {
                if (!window.confirm('清除界面缓存并重新加载？不会删除任务、草稿和设置。')) return
                await window.video2.app.clearCache()
              }}
            >
              清除界面缓存
            </button>
          </div>
          <div className="notice">
            {isMobileClient()
              ? '安卓端日志写入系统日志（logcat）；点「导出/分享日志」会生成日志文本并弹出分享面板，可保存或发送给开发者排查。提交任务失败时，请保留任务 ID 和日志。'
              : '客户端和服务端日志默认写入安装目录的 logs 文件夹；安装目录不可写时会回退到用户数据目录。提交任务失败时，请保留任务 ID 和日志。'}
          </div>
          <div className="notice">
            升级后如果界面看起来还是旧版（例如新功能没出现），点「清除界面缓存」会清掉渲染层缓存并重新加载界面，任务、草稿和设置都不受影响。
          </div>
        </div>

      </div>
    </section>
  )
}

export function RightsPage() {
  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>生成作品权属协议</h1>
          <p>更新日期：2026-12-08</p>
        </div>
      </div>
      <div className="card form-card legal-doc">
        <div className="legal-meta">
          <span>发布方：卧龙AI 项目</span>
          <span>更新日期：2026-12-08</span>
        </div>
        <p>
          本协议用于公示 卧龙AI 在内容输入、视频生成和成片使用方面的权属边界与使用规则。
          卧龙AI 是本地客户端软件，视频生成由用户选择的供应商/模型服务完成；涉及第三方服务的
          权利与义务，以对应服务商的条款为准。
        </p>
        {RIGHTS_SECTIONS.map((section) => (
          <div className="legal-section" key={section.title}>
            <h2>{section.title}</h2>
            {section.paragraphs?.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {section.bullets && (
              <ul>
                {section.bullets.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
          </div>
        ))}
        <div className="notice">
          本协议是产品层面的权属与使用公示，不构成对第三方模型、上游服务或任何素材权利的额外授权，
          也不替代正式的用户服务协议、隐私政策或律师意见。
        </div>
      </div>
    </section>
  )
}

export function AboutPage() {
  const [version, setVersion] = useState('')
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [downloadLinks, setDownloadLinks] = useState<UpdateDownloadLink[]>([])
  const [linksLoading, setLinksLoading] = useState(false)
  const [manualUrl, setManualUrl] = useState('')
  const [sourceMessage, setSourceMessage] = useState('')
  const isMobileApp = isMobileClient()

  useEffect(() => {
    window.video2.app.version().then(setVersion)
    window.video2.updater.status().then(setStatus)
    window.video2.app.getManualDownloadUrl()
      .then(setManualUrl)
      .catch(() => undefined)
    void loadDownloadLinks()
    return window.video2.updater.onStatus(setStatus)
  }, [])

  async function loadDownloadLinks() {
    setLinksLoading(true)
    try {
      setDownloadLinks(await window.video2.app.getUpdateDownloadLinks())
    } catch (error) {
      setSourceMessage(errorText(error))
    } finally {
      setLinksLoading(false)
    }
  }

  async function openDownload(url: string) {
    try {
      await window.video2.app.openExternal(url)
    } catch (error) {
      setSourceMessage(errorText(error))
    }
  }

  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>关于与更新</h1>
          <p>{isMobileApp ? '启动后自动检查更新，下载完成后调起系统安装器覆盖安装。' : '启动后自动检查并下载更新，下载完成后确认安装重启。'}</p>
        </div>
      </div>
      {isMobileApp ? (
        <div className="card form-card">
          <div className="about-row"><span>当前版本</span><strong>v{version || '…'}</strong></div>
          <div className="about-row"><span>最新版本</span><strong>{status?.version || '—'}</strong></div>
          {!status?.error && (
            <div className="path-hint" style={{ marginTop: 8 }}>
              {status?.installing
                ? '正在调起系统安装器…'
                : status?.downloaded
                  ? `v${status.version} 已下载，点击“安装更新”即可覆盖安装`
                  : status?.downloading
                    ? `正在下载 v${status.version || ''}${status.progress ? ` ${status.progress.percent.toFixed(0)}%` : ''}…`
                    : status?.checking
                      ? '正在检查更新…'
                      : status?.available
                        ? `发现新版本 v${status.version}，准备下载…`
                        : status?.version
                          ? `当前已是最新版本 v${status.version}`
                          : '尚未检查更新'}
            </div>
          )}
          {status?.progress && (
            <div className="progress-block">
              <div className="progress-meta">
                <span>
                  {formatBytes(status.progress.transferred)} / {formatBytes(status.progress.total)}
                </span>
                <span>{formatBytes(status.progress.bytesPerSecond)}/s</span>
              </div>
              <div className="progress">
                <div style={{ width: `${status.progress.percent}%` }} />
              </div>
            </div>
          )}
          {status?.available && status?.releaseNotes && (
            <div className="path-hint" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>
              {status.releaseNotes}
            </div>
          )}
          {status?.error && <div className="error">{updateErrorText(status.error)}</div>}
          <div className="actions">
            <button
              className="secondary"
              onClick={() => window.video2.updater.check()}
              disabled={status?.checking || status?.downloading || status?.installing}
            >
              {status?.checking ? '检查中…' : '检查更新'}
            </button>
            {status?.available && !status.downloaded && !status.downloading && (
              <button
                className="primary"
                onClick={() => window.video2.updater.download()}
                disabled={status?.checking}
              >
                下载更新
              </button>
            )}
            {status?.downloaded && (
              <button
                className="primary"
                onClick={() => window.video2.updater.install()}
                disabled={status?.installing}
              >
                {status?.installing ? '正在安装…' : '安装更新'}
              </button>
            )}
            <button className="secondary" onClick={() => window.video2.app.openReleases()}>打开发布页</button>
            {manualUrl && <button className="secondary" onClick={() => openDownload(manualUrl)}>国内镜像下载</button>}
          </div>
          <div className="notice">
            安卓版独立运行：供应商 Key、任务与素材都保存在本机。更新通过发布仓库的最新版本清单（latest-android.yml）检查，下载后调起系统安装器覆盖安装，本地数据不会丢失。
          </div>
        </div>
      ) : (
      <>
      <div className="card form-card">
        <div className="about-row"><span>当前版本</span><strong>v{version || '…'}</strong></div>
        <div className="about-row"><span>最新版本</span><strong>{status?.version || '—'}</strong></div>
        {status?.enabled !== false && !status?.error && (
          <div className="path-hint" style={{ marginTop: 8 }}>
            {status?.installing
              ? status.installStage === 'installing'
                ? '正在静默安装，客户端即将重启…'
                : '正在准备安装：备份当前版本，可能需要约 1 分钟…'
              : status?.downloaded
              ? `v${status.version} 已下载，可以安装并重启`
              : status?.downloading
                ? `正在下载 v${status.version || ''}${
                    status.progress ? ` ${status.progress.percent.toFixed(0)}%` : ''
                  }…`
                : status?.checking
                  ? '正在检查更新…'
                  : status?.available
                    ? `发现新版本 v${status.version}，准备下载…`
                    : status?.version
                      ? `当前已是最新版本 v${status.version}`
                      : '尚未检查更新'}
          </div>
        )}
        {status?.enabled === false && (
          <div className="notice">开发模式不执行更新检查。自动更新只对打包安装版生效。</div>
        )}
        {status?.progress && (
          <div className="progress-block">
            <div className="progress-meta">
              <span>
                {formatBytes(status.progress.transferred)} / {formatBytes(status.progress.total)}
              </span>
              <span>{formatBytes(status.progress.bytesPerSecond)}/s</span>
            </div>
            <div className="progress">
              <div style={{ width: `${status.progress.percent}%` }} />
            </div>
          </div>
        )}
        {status?.installing && (
          <>
            <div className="notice">
              {status.installStage === 'installing'
                ? '正在静默安装，客户端会短暂关闭并自动重启，请不要重复点击。'
                : '正在准备回滚备份（可能需要约 1 分钟），完成后会自动静默安装并重启。'}
            </div>
            <div className="progress installing"><div /></div>
          </>
        )}
        {status?.error && <div className="error">{updateErrorText(status.error)}</div>}
        <div className="actions">
          <button
            className="secondary"
            onClick={() => window.video2.updater.check()}
            disabled={status?.enabled === false || status?.checking || status?.downloading || status?.installing}
          >
            {status?.checking ? '检查中…' : '检查更新'}
          </button>
          {status?.available && !status.downloaded && (
            <button
              className="primary"
              onClick={() => window.video2.updater.download()}
              disabled={status.downloading || status.checking}
            >
              {status.downloading ? '下载中…' : '下载更新'}
            </button>
          )}
          {status?.downloaded && (
            <button
              className="primary"
              onClick={() => window.video2.updater.install()}
              disabled={status.installing}
            >
              {status.installing ? '正在安装…' : '安装并重启'}
            </button>
          )}
          <button className="secondary" onClick={() => window.video2.app.openReleases()}>历史版本 / 手动回退</button>
        </div>
        <div className="notice">
          更新前会备份旧版；新版本启动失败会自动回装。也可从历史版本手动下载覆盖安装。
        </div>
      </div>

      <div className="card form-card">
        <div className="section-title">
          <strong>下载源</strong>
          <span>自动更新失败时，逐个尝试</span>
        </div>
        {linksLoading && <div className="path-hint">正在检测下载源…</div>}
        <div className="source-list">
          {downloadLinks.map((link) => {
            const mirrorIndex = downloadLinks
              .filter((item) => !item.builtIn)
              .findIndex((item) => item.source === link.source) + 1
            return (
              <div className="source-row" key={link.source}>
                <div className="source-info">
                  <strong>{link.builtIn ? 'GitHub 官方源' : `镜像源 ${mirrorIndex}`}</strong>
                </div>
                <span className={link.reachable ? 'source-badge ready' : 'source-badge'}>
                  {link.reachable ? `v${link.version}` : '连接失败'}
                </span>
                <button
                  className="secondary"
                  onClick={() => openDownload(link.reachable ? link.downloadUrl : link.openUrl)}
                >
                  {link.reachable ? '下载' : '打开'}
                </button>
              </div>
            )
          })}
          {manualUrl && (
            <div className="source-row">
              <div className="source-info">
                <strong>网盘手动下载</strong>
                <small>{manualUrl}</small>
              </div>
              <span className="source-badge manual">手动</span>
              <button className="secondary" onClick={() => openDownload(manualUrl)}>打开</button>
            </div>
          )}
        </div>
        <div className="source-foot">
          <button className="link-button" onClick={() => loadDownloadLinks()} disabled={linksLoading}>
            刷新下载源
          </button>
          <span>下载会打开浏览器；一个源不行就点下一个。网盘需手动下载安装包。</span>
        </div>
        {sourceMessage && <div className="message">{sourceMessage}</div>}
      </div>
      </>
      )}

    </section>
  )
}

export default function App() {
  const [tab, setTab] = useState<Tab>('create')
  // 已下载任务共享给任务记录页和创作页右侧面板：任一处下载，两边都显示「打开文件夹」。
  const [downloaded, setDownloaded] = useState<Record<string, string>>({})
  const markDownloaded = (taskId: string, path: string) => {
    setDownloaded((current) => ({ ...current, [taskId]: path }))
  }
  // 复用：把任务内容填进创作页表单（编号保持不变，提交即覆盖原任务）。
  const [reuseTarget, setReuseTarget] = useState<{ task: VideoTask; number: number } | null>(null)
  // 设置页保存或启用模型后递增，通知创作页重新拉取模型下拉。
  const [modelsVersion, setModelsVersion] = useState(0)
  const startReuse = (task: VideoTask, number: number) => {
    // 覆盖后旧产物就作废了，清掉这条任务的下载记录，避免重新生成后还显示旧文件。
    if (task.status === 'succeeded') {
      setDownloaded((current) => {
        if (!(task.id in current)) return current
        const next = { ...current }
        delete next[task.id]
        return next
      })
    }
    setReuseTarget({ task, number })
    setTab('create')
  }
  return (
    <div
      className="app-shell"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      <aside className="sidebar">
        <div className="brand">
          <div className="logo"><img src={dragonIcon} alt="" /></div>
          <div><strong>卧龙AI</strong><span>AI Video</span></div>
        </div>
        <nav>
          <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>视频创作</button>
          <button className={tab === 'tasks' ? 'active' : ''} onClick={() => setTab('tasks')}>任务记录</button>
          <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>设置</button>
          <button className={tab === 'rights' ? 'active' : ''} onClick={() => setTab('rights')}>作品权属</button>
          <button className={tab === 'about' ? 'active' : ''} onClick={() => setTab('about')}>关于与更新</button>
        </nav>
      </aside>
      <main className="content">
        {/* 创作页常驻挂载：切到其它页面时只隐藏，参考图/提示词等草稿不会丢 */}
        <div hidden={tab !== 'create'}>
          <CreatePage
            onOpenTasks={() => setTab('tasks')}
            downloaded={downloaded}
            onDownloaded={markDownloaded}
            reuseTarget={reuseTarget}
            onReuseConsumed={() => setReuseTarget(null)}
            onReuse={startReuse}
            modelsVersion={modelsVersion}
          />
        </div>
        {/* 任务页同样常驻挂载，切换页签不会丢掉筛选和列表状态 */}
        <div hidden={tab !== 'tasks'}>
          <TasksPage
            active={tab === 'tasks'}
            downloaded={downloaded}
            onDownloaded={markDownloaded}
            onReuse={startReuse}
          />
        </div>
        {tab === 'settings' && (
          <SettingsPage onModelsChanged={() => setModelsVersion((current) => current + 1)} />
        )}
        {tab === 'rights' && <RightsPage />}
        {tab === 'about' && <AboutPage />}
      </main>
    </div>
  )
}
