// 文案工作台：作品详情和爆款改写共用。上半部分编辑/提取文案并 AI 校对，下半部分 AI 改写。
// 两个页面原来各有一份近乎相同的实现，电脑版合并到这里。
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { localAsrApi } from '../localAsr'
import { refVideoIssue, type PendingReferenceVideo } from '../../../../shared/refVideo'
import { peer } from '../peerApi'
import { estimatePeerChatCost } from '../core/peerRelay'
import { usePeerEnvVersion } from '../usePeerEnv'
import { copyText, errorText } from '../peerUi'
import type { PeerRewrite, PeerTranscript, PeerWork } from '../../../../shared/peerTypes'
import {
  formatChatCostAmount,
  formatChatCostEstimate,
  formatChatUsage,
  formatChatUsageLine,
  type ChatUsage,
} from '../../../../shared/peerPure'
import {
  appendWorkDesc,
  formatBytes,
  localErrorHint,
  localProgressText,
  localResultSummary,
  type LocalModelStatus,
  type LocalProgress,
} from '../../../../shared/peerTranscribe'

interface TranscriptWorkbenchProps {
  /** 当前作品：带入作品描述、本机提取文案、保存文案都按它来。 */
  work: PeerWork
  /** 下面三项只在挂载时读一次。换了作品或重新解析时外层换 key 重挂，状态就回到新读到的值。 */
  initialTranscript: PeerTranscript | null
  initialRewrites: PeerRewrite[]
  initialText: string
  /** 显示在「AI 改写」卡片里的错误；不传就只上报、不显示。 */
  error?: string
  onCreateWithText: (text: string, video?: PendingReferenceVideo) => void
  onToast: (message: string) => void
  /** 校对/改写开始时传空串清掉旧错误，出错时传错误文案；显示在哪里由外层决定。 */
  onError: (message: string) => void
  /** 本机转写开始/结束时通知外层（爆款改写页据此禁用「解析链接」）。 */
  onTranscribingChange?: (transcribing: boolean) => void
  /** 爆款改写页解析链接后自动开始提取口播文案（首次会先下载离线语音包）。 */
  autoExtract?: boolean
}

export function TranscriptWorkbench({
  work,
  initialTranscript,
  initialRewrites,
  initialText,
  error,
  onCreateWithText,
  onToast,
  onError,
  onTranscribingChange,
  autoExtract = false,
}: TranscriptWorkbenchProps) {
  const awemeId = work.aweme_id
  const [transcript, setTranscript] = useState<PeerTranscript | null>(initialTranscript)
  const [rewrites, setRewrites] = useState<PeerRewrite[]>(initialRewrites)
  const [text, setText] = useState(initialText)
  const [saving, setSaving] = useState(false)
  const [proofreading, setProofreading] = useState(false)
  const [rewriting, setRewriting] = useState(false)
  const [proofreadActual, setProofreadActual] = useState<{ text: string; usage: ChatUsage | null; cost: number | null; model: string } | null>(null)
  const [rewriteActual, setRewriteActual] = useState<{ source: string; usage: ChatUsage | null; cost: number | null; model: string } | null>(null)
  const [rwCount, setRwCount] = useState(3)
  const [model, setModel] = useState<LocalModelStatus | null>(null)
  const [modelProgress, setModelProgress] = useState<LocalProgress | null>(null)
  const [downloadingModel, setDownloadingModel] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [transcribeProgress, setTranscribeProgress] = useState<LocalProgress | null>(null)
  const [localError, setLocalError] = useState('')
  const [localVideo, setLocalVideo] = useState<PendingReferenceVideo | null>(null)
  const [bringVideo, setBringVideo] = useState(false)
  const [preparingVideo, setPreparingVideo] = useState(false)
  const [videoProgress, setVideoProgress] = useState<LocalProgress | null>(null)
  // 费用预估同步读运行环境缓存，切换供应商或目录刷新后要重新渲染。
  usePeerEnvVersion()

  useEffect(() => {
    void (async () => {
      try {
        setModel(await localAsrApi.status())
      } catch {
        // 读取本机模型状态失败时按未安装处理。
      }
    })()
  }, [])

  // 爆款改写解析成功后直接出文案：本机转写就绪就自动开始，没装语音包会先自动下载。
  const autoExtractStarted = useRef(false)
  useEffect(() => {
    if (!autoExtract || autoExtractStarted.current || model === null) return
    if (work.is_image || !model.supported) return
    autoExtractStarted.current = true
    void extractLocal()
  }, [autoExtract, model, work.is_image])

  async function downloadModel(): Promise<boolean> {
    if (downloadingModel) return false
    setDownloadingModel(true)
    setLocalError('')
    setModelProgress(null)
    try {
      const status = await localAsrApi.downloadModel(undefined, (next) => setModelProgress(next))
      setModel(status)
      return true
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(`下载离线语音包失败：${hint}`)
      return false
    } finally {
      setDownloadingModel(false)
      setModelProgress(null)
    }
  }

  async function extractLocal() {
    if (transcribing || downloadingModel) return
    if (work.is_image) {
      onToast('图文作品没有音轨，可直接用作品描述作为文案')
      return
    }
    if (!model?.installed) {
      const ready = await downloadModel()
      if (!ready) return
    }
    setTranscribing(true)
    onTranscribingChange?.(true)
    setLocalError('')
    setTranscribeProgress(null)
    try {
      const result = await localAsrApi.transcribe(work.video_url, awemeId, (next) => setTranscribeProgress(next))
      const textValue = String(result.text || '').trim()
      setText(textValue)
      if (result.video_path) {
        setLocalVideo({
          path: String(result.video_path),
          filename: String(result.video_name || `${awemeId || 'video'}.mp4`),
          durationSec: Number(result.video_duration_sec || 0),
          size: Number(result.video_bytes || 0),
          width: Number(result.video_width || 0),
          height: Number(result.video_height || 0),
        })
      }
      // 识别完自动落库，避免用户忘记保存。
      let saved = true
      try {
        setTranscript(await peer.saveTranscript(awemeId, textValue))
      } catch {
        saved = false
      }
      onToast(saved ? localResultSummary(result) : `${localResultSummary(result)}；自动保存失败，请点「保存文案」重试`)
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(hint)
    } finally {
      setTranscribing(false)
      onTranscribingChange?.(false)
      setTranscribeProgress(null)
    }
  }

  function fillDesc() {
    const result = appendWorkDesc(text, work.desc_text)
    if (result.action === 'empty') {
      onToast('这条作品没有作品描述')
      return
    }
    if (result.action === 'skip') {
      onToast('作品描述已在文案中')
      return
    }
    setText(result.text)
    onToast(result.action === 'append' ? '已追加到文案末尾（未覆盖原文案）' : '已带入作品描述')
  }

  async function cancelLocal() {
    try {
      await localAsrApi.cancel()
      onToast('正在取消本机转写…')
    } catch {
      // 忽略取消失败。
    }
  }

  async function saveText() {
    if (!awemeId) return
    if (!text.trim()) {
      onToast('文案不能为空')
      return
    }
    setSaving(true)
    try {
      setTranscript(await peer.saveTranscript(awemeId, text.trim()))
      onToast('文案已保存')
    } catch (err) {
      onToast(`保存失败：${errorText(err)}`)
    } finally {
      setSaving(false)
    }
  }

  async function doCopy(content: string, label: string) {
    if (!content.trim()) {
      onToast('没有可复制的内容')
      return
    }
    const ok = await copyText(content)
    onToast(ok ? `${label}已复制` : '复制失败，请手动选中文字复制')
  }

  async function doProofread() {
    if (proofreading) return
    if (!text.trim()) {
      onToast('请先提取或填写文案，再点 AI 校对')
      return
    }
    setProofreading(true)
    onError('')
    try {
      const result = await peer.proofread(text.trim())
      const corrected = String(result.text || '').trim()
      setText(corrected)
      let saved = true
      try {
        setTranscript(await peer.saveTranscript(awemeId, corrected))
      } catch {
        saved = false
      }
      setProofreadActual({ text: corrected, usage: result.usage, cost: result.cost, model: result.model })
      const usageText = formatChatUsage(result.usage, result.cost)
      onToast(`AI 校对完成（${result.model}${usageText ? `，${usageText}` : ''}）${saved ? '，已自动保存' : '；自动保存失败，请点「保存文案」重试'}`)
    } catch (err) {
      const message = errorText(err)
      onError(message)
      onToast(message)
    } finally {
      setProofreading(false)
    }
  }

  async function doRewrite() {
    if (!awemeId) return
    if (!text.trim()) {
      onToast('请先填写或提取文案，再点 AI 改写')
      return
    }
    setRewriting(true)
    onError('')
    const sourceText = text
    try {
      // 先把当前文案落库，避免改写基于旧文案；同时更新状态，徽标才会从「未提取」变成「已提取」。
      if (text.trim() !== (transcript?.corrected_text || '')) {
        setTranscript(await peer.saveTranscript(awemeId, text.trim()))
      }
      const result = await peer.rewrite(awemeId, { count: rwCount })
      setRewriteActual({ source: sourceText, usage: result.usage, cost: result.cost, model: result.model })
      const usageText = formatChatUsage(result.usage, result.cost)
      onToast(`改写完成：${result.items.length} 条（${result.model}${usageText ? `，${usageText}` : ''}）`)
      // 改写记录以库里的为准，重新读一次。
      const detail = await peer.detail(awemeId)
      setRewrites(detail.rewrites)
    } catch (err) {
      const message = errorText(err)
      onError(message)
      onToast(message)
    } finally {
      setRewriting(false)
    }
  }

  /** 取原视频：转写时已保留就直接用，否则临时下载；不满足参考视频限制时提示并返回 null。 */
  async function prepareVideoForCreate(): Promise<PendingReferenceVideo | null> {
    if (localVideo) {
      const issue = refVideoIssue(localVideo)
      if (issue) {
        setLocalError(issue)
        onToast(issue)
        return null
      }
      return localVideo
    }
    if (!model?.supported) {
      onToast('当前环境暂不支持自动下载原视频，请在创作页手动上传参考视频')
      return null
    }
    setPreparingVideo(true)
    setLocalError('')
    setVideoProgress(null)
    try {
      const result = await localAsrApi.downloadVideo(work.video_url, awemeId, (next) => setVideoProgress(next))
      const video: PendingReferenceVideo = {
        path: String(result.video_path || ''),
        filename: String(result.video_name || `${awemeId || 'video'}.mp4`),
        durationSec: Number(result.duration_sec || 0),
        size: Number(result.video_bytes || 0),
        width: Number(result.width || 0),
        height: Number(result.height || 0),
      }
      if (!video.path) throw new Error('原视频下载失败')
      const issue = refVideoIssue(video)
      if (issue) {
        setLocalError(issue)
        onToast(issue)
        return null
      }
      setLocalVideo(video)
      return video
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(`下载原视频失败：${hint}`)
      return null
    } finally {
      setPreparingVideo(false)
      setVideoProgress(null)
    }
  }

  async function makeVideo(content: string, saveFirst: boolean) {
    if (preparingVideo) return
    const value = content.trim()
    if (!value) {
      onToast('文案为空，无法带入创作页')
      return
    }
    if (saveFirst && awemeId) {
      try {
        setTranscript(await peer.saveTranscript(awemeId, value))
      } catch {
        // 保存失败不阻断带入创作页。
      }
    }
    let video: PendingReferenceVideo | undefined
    if (bringVideo && !work.is_image) {
      const prepared = await prepareVideoForCreate()
      if (!prepared) return
      video = prepared
    }
    onCreateWithText(value, video)
  }

  const hasText = Boolean(text.trim())
  const proofreadEstimate = hasText ? estimatePeerChatCost('proofread', text) : null
  const rewriteEstimate = hasText ? estimatePeerChatCost('rewrite', text, rwCount) : null
  const proofreadEstimateText = proofreadEstimate ? formatChatCostEstimate(proofreadEstimate) : ''
  const rewriteEstimateText = rewriteEstimate ? formatChatCostEstimate(rewriteEstimate) : ''
  const proofreadCostTag = proofreadEstimate && proofreadEstimate.estimated_cost !== null
    ? `约${formatChatCostAmount(proofreadEstimate.estimated_cost)}`
    : ''
  const rewriteCostTag = rewriteEstimate && rewriteEstimate.estimated_cost !== null
    ? `约${formatChatCostAmount(rewriteEstimate.estimated_cost)}`
    : ''
  const proofreadActualLine = proofreadActual && proofreadActual.text === text
    ? formatChatUsageLine(proofreadActual.usage, proofreadActual.cost, proofreadActual.model)
    : ''
  const rewriteActualLine = rewriteActual && rewriteActual.source === text
    ? formatChatUsageLine(rewriteActual.usage, rewriteActual.cost, rewriteActual.model)
    : ''

  return (
    <>
      <div className="m-card p-detail-block">
        <textarea
          className="p-textarea"
          rows={6}
          value={text}
          placeholder="粘贴口播文案，或点「带入作品描述」作为校对/改写的基础"
          onChange={(event) => setText(event.target.value)}
        />
        <p className="p-hint">
          先粘贴口播文案或带入作品描述，再点「AI 校对」修正同音字和标点，最后 AI 改写。
        </p>

        {model && !model.supported && (
          <p className="p-hint">当前环境暂不支持本机提取文案，请先把口播文案粘贴到上方。</p>
        )}

        {model?.supported && !model.installed && (
          <div className="p-model-box">
            <div className="p-model-info">
              <strong>首次使用需先下载离线语音包（约 240MB）</strong>
              <span>点下方「本机提取文案」会自动下载语音包（含运行库合计约 300MB），下载完成后自动开始识别口播文案；一次下载长期可用，视频与音频只在本机处理，不上传、不扣接口费。</span>
            </div>
            {downloadingModel && (
              <div className="p-progress">
                <div className="p-progress-head">
                  <span>{modelProgress ? localProgressText(modelProgress) : '正在下载离线语音包…'}</span>
                  <span>{Math.round(modelProgress?.percent || 0)}%</span>
                </div>
                <div className="p-progress-bar">
                  <span style={{ width: `${Math.max(0, Math.min(100, Math.round(modelProgress?.percent || 0)))}%` }} />
                </div>
                <p className="p-hint">下载完成后会自动继续提取文案，无需再次点击；中断后再次点击可断点续传。</p>
              </div>
            )}
          </div>
        )}

        {model?.supported && model.installed && (
          <div className="p-model-box ready">
            <div className="p-model-info">
              <strong>离线语音包已就绪</strong>
              <span>{model.model || 'SenseVoice int8'} · {formatBytes(model.model_size)} · 点下方「本机提取文案」开始，视频与音频只在本机处理</span>
            </div>
          </div>
        )}

        {work.is_image && (
          <p className="p-hint">图文作品没有音轨，可直接点「带入作品描述」作为文案。</p>
        )}

        {transcribing && (
          <div className="p-progress">
            <div className="p-progress-head">
              <span>{transcribeProgress ? localProgressText(transcribeProgress) : '准备本机转写…'}</span>
              <span>{Math.round(transcribeProgress?.percent || 0)}%</span>
            </div>
            <div className="p-progress-bar">
              <span style={{ width: `${Math.max(0, Math.min(100, Math.round(transcribeProgress?.percent || 0)))}%` }} />
            </div>
            <p className="p-hint">全在本机处理，不消耗供应商流量；长视频耗时略久，请保持页面在前台。</p>
          </div>
        )}

        {preparingVideo && (
          <div className="p-progress">
            <div className="p-progress-head">
              <span>{videoProgress ? localProgressText(videoProgress) : '正在准备原视频…'}</span>
              <span>{Math.round(videoProgress?.percent || 0)}%</span>
            </div>
            <div className="p-progress-bar">
              <span style={{ width: `${Math.max(0, Math.min(100, Math.round(videoProgress?.percent || 0)))}%` }} />
            </div>
            <p className="p-hint">原视频只在本机下载，带入创作页后作为参考视频上传。</p>
          </div>
        )}

        {localError && <div className="p-error">{localError}</div>}

        {model?.supported && !work.is_image && (
          <div className="p-local-ops">
            {transcribing ? (
              <button className="secondary p-full-btn" onClick={() => void cancelLocal()}>取消本机转写</button>
            ) : downloadingModel ? (
              <button className="secondary p-full-btn" disabled>
                <Icon name="radar" size={15} />正在下载离线语音包…
              </button>
            ) : (
              <button className="primary p-full-btn" onClick={() => void extractLocal()} disabled={saving}>
                <Icon name="magic" size={16} />本机提取文案（离线，不耗流量）
              </button>
            )}
          </div>
        )}

        <div className="p-local-ops">
          <button
            className="secondary p-full-btn"
            onClick={() => void doProofread()}
            disabled={proofreading || transcribing || !text.trim()}
          >
            <Icon name="magic" size={16} />
            {proofreading ? 'AI 校对中…' : proofreadCostTag ? `AI 校对 · ${proofreadCostTag}` : 'AI 校对'}
          </button>
        </div>
        {proofreading ? (
          <p className="p-cost">正在请求供应商对话模型校对，约 5~20 秒，请稍候…</p>
        ) : proofreadActualLine ? (
          <p className="p-cost actual">{proofreadActualLine}</p>
        ) : proofreadEstimateText ? (
          <p className="p-cost">{proofreadEstimateText}</p>
        ) : (
          <p className="p-cost muted">提取或填写文案后显示费用预估</p>
        )}

        {!work.is_image && model?.supported && (
          <label className="p-bring-video">
            <input
              type="checkbox"
              checked={bringVideo}
              onChange={(event) => setBringVideo(event.target.checked)}
              disabled={transcribing || preparingVideo}
            />
            <span>
              同时带入原视频作参考视频
              <small>需使用支持参考视频的模型；原视频可能按输入时长计费，超过 15/30 秒、50MB 或低于 480P 暂不能带入。</small>
            </span>
          </label>
        )}

        <div className="p-btn-grid">
          <button className="secondary" onClick={fillDesc} disabled={!work.desc_text}>
            {text.trim() && !text.includes((work.desc_text || '').trim()) ? '追加作品描述' : '带入作品描述'}
          </button>
          <button className="secondary" onClick={() => void doCopy(text, '文案')}>复制文案</button>
          <button className="secondary" onClick={() => void makeVideo(text, true)} disabled={preparingVideo}>制作视频</button>
          <button className="primary" onClick={() => void saveText()} disabled={saving}>
            {saving ? '保存中…' : '保存文案'}
          </button>
        </div>
      </div>

      <div className="m-card p-detail-block">
        <div className="p-block-head">
          <strong>AI 改写</strong>
          <span className="p-chip">供应商模型</span>
        </div>
        <p className="p-hint">基于上方文案生成改写变体，使用当前启用供应商的对话模型。</p>
        <div className="p-rewrite-ops">
          <select value={rwCount} onChange={(event) => setRwCount(Number(event.target.value))} disabled={rewriting}>
            <option value={1}>1 条</option>
            <option value={2}>2 条</option>
            <option value={3}>3 条</option>
          </select>
          <button className="primary" onClick={() => void doRewrite()} disabled={rewriting}>
            <Icon name="magic" size={16} />
            {rewriting ? '改写中…' : rewriteCostTag ? `AI 改写 · ${rewriteCostTag}` : 'AI 改写'}
          </button>
        </div>
        {rewriting ? (
          <p className="p-cost">正在请求供应商模型生成改写，约 10~40 秒，请稍候…</p>
        ) : rewriteActualLine ? (
          <p className="p-cost actual">{rewriteActualLine}</p>
        ) : rewriteEstimateText ? (
          <p className="p-cost">{rewriteEstimateText}</p>
        ) : (
          <p className="p-cost muted">提取或填写文案后显示费用预估</p>
        )}
        {error && <div className="p-error">{error}</div>}
        {rewrites.map((rewrite) => (
          <div className="p-rw-card" key={rewrite.id}>
            <div className="p-rw-head">
              <span className="p-chip accent">{rewrite.angle || '改写'}</span>
              <span className="p-rw-time">{rewrite.created_at}</span>
            </div>
            <p className="p-rw-content">{rewrite.content}</p>
            <div className="p-rw-ops">
              <button className="p-op" onClick={() => void doCopy(rewrite.content, '改写稿')}>
                <Icon name="copy" size={14} />复制
              </button>
              <button className="p-op accent" onClick={() => void makeVideo(rewrite.content, false)} disabled={preparingVideo}>
                <Icon name="video" size={14} />制作视频
              </button>
            </div>
          </div>
        ))}
        {!rewriting && rewrites.length === 0 && (
          <div className="p-empty-inline">还没有改写结果，点上方「AI 改写」生成。</div>
        )}
      </div>
    </>
  )
}
