// 提示词编辑器的富文本互转：把「图片1」这类素材引用渲染成标记，再原样序列化回文本。
import type { ReferenceImage } from '../../../shared/types'

// 删除中间素材时同步重排提示词里的 @图片N/@视频N/@音频N，避免编号错位。
export function renumberMentions(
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


// 这里拼的是 HTML 字符串而不是 React 节点，引号也要转义，否则放进属性里的值（比如缩略图地址）能提前闭合标签。
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}


export type MentionKind = '图片' | '视频' | '音频'


// 素材是否仍在提示词里被引用（@图片N / 图片N 都算，提示词里带空格也认）。
export function mentionsMaterial(text: string, kind: MentionKind, index: number): boolean {
  return new RegExp(`@?${kind}\\s*${index + 1}(?!\\d)`).test(text)
}


export function materialAt(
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
export function renderPromptHtml(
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
        return `<span class="prompt-token" contenteditable="false" data-token="${label}"><img src="${escapeHtml(item.preview)}" alt="">${label}</span>`
      }
      const icon = kind === '图片' ? '🖼' : kind === '视频' ? '🎬' : '🎵'
      return `<span class="prompt-token" contenteditable="false" data-token="${label}"><span class="prompt-token-icon">${icon}</span>${label}</span>`
    },
  ).replace(/\n/g, '<br>')
}


export function serializePrompt(root: HTMLElement): string {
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
