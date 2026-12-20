// 创作页的提示词编辑器。
import { useEffect, useRef, useState } from 'react'
import type { ReferenceImage } from '../../../shared/types'
import { materialAt, renderPromptHtml, serializePrompt, type MentionKind } from './promptHtml'

// 提示词编辑器：@图片N 直接显示成内联缩略图，提交时仍序列化为纯文本。
export function PromptEditor({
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
