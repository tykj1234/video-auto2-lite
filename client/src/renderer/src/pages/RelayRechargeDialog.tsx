// 充值兑换码弹窗（两端共用）：输入兑换码充值到默认供应商账户，成功后自动刷新各处余额。
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RelayRedeemResult } from '../../../shared/types'
import { normalizeRedeemCode, redeemAmount, redeemErrorMessage } from '../../../shared/redeem'
import { cny, errorText } from './common'
import { notifyBalanceChanged, redeemRelayCode } from './relayBalance'

/** 去购买跳转地址：默认打开卧龙AI平台门户。 */
const BUY_URL = 'https://122.51.215.66/portal/'

interface RelayRechargeDialogProps {
  /** 当前余额文案，直接复用页面余额行的显示。 */
  balanceLabel: string
  onClose: () => void
  /** 兑换成功回调：页面借此弹提示或做其它处理（余额会自动刷新）。 */
  onSuccess?: (amount: number | null) => void
  /** 超时等结果未知的情况：先刷新余额确认是否到账。 */
  onRefresh?: () => void
}

export function RelayRechargeDialog({
  balanceLabel,
  onClose,
  onSuccess,
  onRefresh,
}: RelayRechargeDialogProps) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [hint, setHint] = useState('')
  const [success, setSuccess] = useState<{ amount: number | null } | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  async function pasteCode() {
    setHint('')
    try {
      const text = await navigator.clipboard.readText()
      if (text) setCode(normalizeRedeemCode(text))
    } catch {
      setHint('无法读取剪贴板，请手动粘贴兑换码')
    }
  }

  async function submit() {
    if (busy) return
    const value = normalizeRedeemCode(code)
    if (!value) {
      setError('请输入兑换码')
      return
    }
    setBusy(true)
    setError('')
    setHint('')
    let result: RelayRedeemResult
    try {
      result = await redeemRelayCode(value)
    } catch (err) {
      result = {
        supported: true,
        ok: false,
        redemption: null,
        error: { code: 'client_error', message: errorText(err) },
      }
    }
    setBusy(false)
    if (result.ok) {
      const amount = redeemAmount(result.redemption)
      setSuccess({ amount })
      setCode('')
      // 广播给所有显示余额的地方（创作页、设置页、账号卡片）一起刷新。
      notifyBalanceChanged()
      onSuccess?.(amount)
      return
    }
    const errCode = result.error?.code || ''
    setError(redeemErrorMessage(errCode, result.error?.message))
    if (errCode === 'redeem_timeout') onRefresh?.()
  }

  async function openBuy() {
    try {
      await window.video2.app.openExternal(BUY_URL)
    } catch {
      setHint('无法打开浏览器，请手动前往购买')
    }
  }

  // 挂到 body 上：弹窗可能渲染在带毛玻璃/变换的卡片里，直接放在里面会被卡片限制定位、还可能被后面的模块盖住。
  return createPortal(
    <div
      className="preview-overlay"
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div className="preview-dialog recharge-dialog" onClick={(event) => event.stopPropagation()}>
        <div className="preview-head">
          <strong>充值兑换码</strong>
          <button className="secondary" onClick={onClose} disabled={busy}>关闭</button>
        </div>

        {success ? (
          <>
            <div className="recharge-success">
              <strong>充值成功</strong>
              <p>
                {success.amount !== null ? `已到账 ${cny(success.amount)}，` : ''}
                当前余额：{balanceLabel}
              </p>
            </div>
            <div className="recharge-actions">
              <button className="primary" onClick={onClose}>完成</button>
            </div>
          </>
        ) : (
          <>
            <p className="recharge-balance">当前余额：<strong>{balanceLabel}</strong></p>
            <label className="recharge-field">
              <span>兑换码</span>
              <div className="recharge-input-row">
                <input
                  ref={inputRef}
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value)
                    if (error) setError('')
                    if (hint) setHint('')
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void submit()
                  }}
                  placeholder="请输入或粘贴兑换码"
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button className="secondary" onClick={() => void pasteCode()} disabled={busy}>粘贴</button>
              </div>
            </label>
            {error && <div className="error recharge-message">{error}</div>}
            {hint && <div className="recharge-hint">{hint}</div>}
            <div className="recharge-actions">
              <button className="secondary" onClick={onClose} disabled={busy}>取消</button>
              <button className="primary" onClick={() => void submit()} disabled={busy}>
                {busy ? '充值中…' : '立即充值'}
              </button>
            </div>
            <p className="recharge-foot">
              还没有兑换码？
              <button className="link-button" onClick={() => void openBuy()} disabled={busy}>去购买</button>
            </p>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
