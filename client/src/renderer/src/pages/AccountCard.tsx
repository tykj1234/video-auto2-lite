// 账号卡片（电脑侧边栏、安卓首页和「我的」共用）：未登录时引导登录和注册；已登录显示余额、充值和刷新。
import { useState, type KeyboardEvent } from 'react'
import { useAccountInfo } from './accountStore'
import { balanceText, useRelayBalance } from './relayBalance'
import { RelayRechargeDialog } from './RelayRechargeDialog'
import { RELAY_REGISTER_URL } from './siteLinks'

export type AccountCardVariant = 'mobile' | 'sidebar'

export interface AccountCardProps {
  variant?: AccountCardVariant
  /** 点登录 / 账号区域时进入设置页（设置页第一块就是账号与 API Key）。 */
  onOpenSettings: () => void
  onToast?: (message: string) => void
}

export function AccountCard({ variant = 'mobile', onOpenSettings, onToast }: AccountCardProps) {
  const { loading, state, provider } = useAccountInfo()
  const [rechargeOpen, setRechargeOpen] = useState(false)
  const isDefault = state === 'default'
  const { result, loading: balanceLoading, refresh } = useRelayBalance(
    isDefault,
    provider?.id || '',
    provider?.base_url || '',
  )
  const className = `account-card account-card-${variant}`

  async function openRegister() {
    try {
      await window.video2.app.openExternal(RELAY_REGISTER_URL)
    } catch {
      onToast?.('无法打开注册页，请到设置页复制注册网址')
    }
  }

  function openOnKey(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onOpenSettings()
    }
  }

  if (loading) {
    return (
      <div className={className}>
        <div className="account-card-head"><strong>账号</strong></div>
        <small className="account-card-sub">正在读取账号…</small>
      </div>
    )
  }

  if (state === 'unlogged') {
    return (
      <div className={className}>
        <div className="account-card-body" role="button" tabIndex={0} onClick={onOpenSettings} onKeyDown={openOnKey}>
          <div className="account-card-head">
            <strong>未登录</strong>
            <span className="account-card-chip account-card-chip-muted">未配置 API Key</span>
          </div>
          <small className="account-card-sub">登录后查看余额、充值，开始 AI 创作</small>
        </div>
        <div className="account-card-actions">
          <button type="button" className="primary" onClick={onOpenSettings}>登录</button>
          <button type="button" className="secondary" onClick={() => void openRegister()}>注册新账号</button>
        </div>
        <small className="account-card-tip">已有 API Key？点「登录」直接粘贴即可</small>
      </div>
    )
  }

  if (state === 'custom') {
    return (
      <div className={className}>
        <div className="account-card-body" role="button" tabIndex={0} onClick={onOpenSettings} onKeyDown={openOnKey}>
          <div className="account-card-head">
            <strong>{provider?.provider_name || '自定义供应商'}</strong>
            <span className="account-card-chip">已登录</span>
          </div>
          <small className="account-card-sub">自定义供应商 · 余额请到供应商后台查看</small>
        </div>
        <div className="account-card-actions">
          <button type="button" className="secondary" onClick={onOpenSettings}>账号与设置</button>
        </div>
      </div>
    )
  }

  return (
    <div className={className}>
      <div className="account-card-body" role="button" tabIndex={0} onClick={onOpenSettings} onKeyDown={openOnKey}>
        <div className="account-card-head">
          <strong>{provider?.provider_name || '卧龙AI默认'}</strong>
          <span className="account-card-chip">已登录</span>
        </div>
        <div className="account-card-balance">
          <span>余额</span>
          <strong className={result?.ok ? '' : 'muted'}>{balanceText(result, balanceLoading)}</strong>
        </div>
      </div>
      <div className="account-card-actions">
        <button
          type="button"
          className="primary"
          onClick={(event) => {
            event.stopPropagation()
            setRechargeOpen(true)
          }}
        >
          充值
        </button>
        <button
          type="button"
          className="secondary"
          onClick={(event) => {
            event.stopPropagation()
            refresh()
          }}
          disabled={balanceLoading}
        >
          {balanceLoading ? '刷新中…' : '刷新'}
        </button>
      </div>
      {rechargeOpen && (
        <RelayRechargeDialog
          balanceLabel={balanceText(result, balanceLoading)}
          onClose={() => setRechargeOpen(false)}
          onRefresh={refresh}
        />
      )}
    </div>
  )
}
