// 任务相关的界面小件：状态文案、任务编号、消息里的素材高亮、错误块。创作页和任务页共用。
import { useState } from 'react'
import type { VideoTask } from '../../../shared/types'
import { copyPlainText } from './common'

export const STATUS_TEXT: Record<VideoTask['status'], string> = {
  queued: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
}


/** 任务编号：按创建时间从早到晚固定成 1、2、3…，与列表排序无关。 */
export function taskNumberMap(tasks: VideoTask[]): Record<string, number> {
  const ordered = [...tasks].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  const map: Record<string, number> = {}
  ordered.forEach((task, index) => {
    map[task.id] = index + 1
  })
  return map
}


// 复用提示里的「建议先下载原视频」单独红色加粗强调
export const DOWNLOAD_HINT = '建议先下载原视频'


export function MessageText({ text }: { text: string }) {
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
export function TaskErrorBlock({ message }: { message: string }) {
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
