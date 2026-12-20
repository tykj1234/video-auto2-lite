// 添加对标：粘贴链接/抖音号 → 解析 → 添加并同步作品（电脑版用弹窗打开）。
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { peer } from '../peerApi'
import { errorText, chargedSuffix, type PeerRoute } from '../peerUi'
import { PeerHeader } from '../components/PeerHeader'
import { Avatar } from '../components/Avatar'
import type { PeerResolveResult } from '../../../../shared/peerTypes'
import { formatCount } from '../../../../shared/peerPure'

export function PeerAdd({
  onBack,
  onPush,
  onToast,
}: {
  onBack: () => void
  onPush: (route: PeerRoute) => void
  onToast: (message: string) => void
}) {
  const [input, setInput] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolved, setResolved] = useState<PeerResolveResult | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [showHelp, setShowHelp] = useState(false)
  // 弹窗关掉后组件卸载，异步流程回来时据此判断要不要继续跳转。
  // 挂载时重新置回 true：开发模式的严格模式会挂载、卸载、再挂载一次，不能只靠初始值。
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  async function pasteFromClipboard() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText()
        if (text && text.trim()) {
          setInput(text.trim())
          onToast('已粘贴剪贴板内容')
          return
        }
        onToast('剪贴板为空，请先在抖音复制分享链接')
        return
      }
    } catch {
      // 无剪贴板权限时提示手动粘贴。
    }
    onToast('无法读取剪贴板，请按 Ctrl+V 粘贴')
  }

  async function resolve() {
    const link = input.trim()
    if (!link) {
      setError('请先粘贴抖音链接或输入抖音号')
      return
    }
    setResolving(true)
    setError('')
    setResolved(null)
    try {
      const result = await peer.resolve(link)
      setResolved(result)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setResolving(false)
    }
  }

  async function add() {
    if (!resolved) return
    if (resolved.exists && resolved.account_id) {
      onPush({ view: 'works', accountId: resolved.account_id })
      return
    }
    setAdding(true)
    setError('')
    try {
      const added = await peer.addAccount(resolved.card)
      onToast(added.existed ? '该账号已在监控中，正在打开…' : '已添加，正在同步作品…')
      if (!added.existed) {
        const sync = await peer.syncAccount(added.id)
        if (sync.ok) onToast(`同步完成：共 ${sync.total || 0} 条作品${chargedSuffix(sync.charged_cents)}`)
        else onToast(`账号已添加，同步失败：${sync.error || '请稍后手动同步'}`)
      }
      // 弹窗中途被关掉了：账号已经添加好，不再自动跳转，免得把用户带到别处。
      if (!aliveRef.current) return
      onPush({ view: 'works', accountId: added.id })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setAdding(false)
    }
  }

  const card = resolved?.card

  return (
    <div className="m-page m-peer">
      <PeerHeader title="添加对标" subtitle="粘贴抖音视频链接/口令，或输入抖音号 / 平台数字用户 ID" onBack={onBack} />

      <div className="m-card p-form">
        <label className="p-label">视频分享链接 / 分享口令 / 抖音号 / 平台用户ID</label>
        <div className="p-input-wrap">
          <textarea
            rows={4}
            value={input}
            placeholder="例如：https://v.douyin.com/xxxx/ 或 https://www.douyin.com/video/7412345678901234567 或 cctvnews"
            onChange={(event) => setInput(event.target.value)}
          />
          <button className="p-paste-btn" onClick={() => void pasteFromClipboard()}>
            <Icon name="copy" size={14} />
            一键粘贴
          </button>
        </div>
        <button className="m-link p-help-toggle" onClick={() => setShowHelp((value) => !value)}>
          如何获取账号链接 / 抖音号？
        </button>
        {showHelp && (
          <div className="p-help">
            <p>方式一（推荐）：打开抖音找到对标账号的视频 → 分享 → 复制链接 → 回来点「一键粘贴」→「解析对标账号」。</p>
            <p>方式二：进入对标账号主页，头像下方「抖音号」复制或记下来，直接输入（不带 @）。</p>
            <p>说明：作品详情接口覆盖有限，若提示「该作品暂未收录」，改用抖音号添加即可（未收录不扣费）。</p>
          </div>
        )}
        <button className="primary p-full-btn" onClick={() => void resolve()} disabled={resolving}>
          {resolving ? '解析中…' : '解析对标账号'}
        </button>
        {error && <div className="p-error">{error}</div>}
      </div>

      {card && (
        <div className="m-card p-resolved">
          <div className="p-resolved-head">
            <Avatar url={card.avatar_url} name={card.nickname} size={54} />
            <div className="p-resolved-text">
              <strong>{card.nickname || '未命名账号'}</strong>
              <span>{card.unique_id ? `抖音号 ${card.unique_id}` : card.platform_uid ? `UID ${card.platform_uid}` : '—'}</span>
            </div>
          </div>
          <div className="p-resolved-stats">
            <div><strong>{formatCount(card.follower_count)}</strong><span>粉丝</span></div>
            {card.platform_uid && <div><strong>{card.platform_uid}</strong><span>平台用户ID</span></div>}
            <div>
              <strong>
                {resolved?.kind === 'video' ? '视频链接' : resolved?.kind === 'platform_uid' ? '用户ID' : '抖音号'}
              </strong>
              <span>解析方式</span>
            </div>
          </div>
          {resolved?.work?.desc_text && (
            <p className="p-signature">来源作品：{resolved.work.desc_text.slice(0, 80)}</p>
          )}
          {card.signature && <p className="p-signature">{card.signature}</p>}
          <button className="primary p-full-btn" onClick={() => void add()} disabled={adding}>
            {resolved?.exists
              ? '已在监控，去查看作品'
              : adding ? '正在添加并同步作品…' : '添加账号'}
          </button>
          <p className="p-hint">解析和同步都走供应商数据接口、按次计费（各 ¥0.10/次，失败不扣费）；单账号每次拉取最近 50 条作品，作品更多的可在作品页逐页加载（每页各 ¥0.10）。</p>
        </div>
      )}
    </div>
  )
}
