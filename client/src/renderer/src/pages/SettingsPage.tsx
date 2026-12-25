// 设置页（两端共用）：第一块是账号与 API Key（登录、余额、充值），其余收在“高级设置”里。
import { useEffect, useState } from 'react'
import type { ClientSettings, ProviderProfile, RelayModel } from '../../../shared/types'
import { accountStateOf } from '../../../shared/account'
import { copyPlainText, isMobileClient, errorText } from './common'
import { modelTagsText, modelStatsText } from './modelLabels'
import { notifyAccountChanged } from './accountStore'
import { useRelayBalance, balanceText, notifyBalanceChanged } from './relayBalance'
import { RelayRechargeDialog } from './RelayRechargeDialog'
import { MobileOptionPicker } from './OptionPicker'
import { DEFAULT_RELAY_BASE_URL, RELAY_KEYS_URL, RELAY_REGISTER_URL } from './siteLinks'

// 官方默认供应商，添加供应商时地址默认就填好，不用客户自己想。
const DEFAULT_PROVIDER_BASE_URL = DEFAULT_RELAY_BASE_URL


export function SettingsPage({ onModelsChanged }: { onModelsChanged?: () => void }) {
  const [settings, setSettings] = useState<ClientSettings>({ serverUrl: '', accessToken: '', downloadDir: '' })
  const [providers, setProviders] = useState<ProviderProfile[]>([])
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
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
  const [rechargeOpen, setRechargeOpen] = useState(false)
  const [portalCopied, setPortalCopied] = useState(false)
  const [registerCopied, setRegisterCopied] = useState(false)
  // 账号与 API Key（第一块）：未登录填 Key 登录，已登录可换 Key。
  const [accountKey, setAccountKey] = useState('')
  const [changingKey, setChangingKey] = useState(false)
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountNotice, setAccountNotice] = useState('')
  const [accountError, setAccountError] = useState('')

  const editingProvider = editingId ? providers.find((item) => item.id === editingId) || null : null
  const activeProvider = providers.find((item) => item.active) || null
  const defaultProvider = providers.find((item) => item.default_relay) || null
  const accountState = accountStateOf(activeProvider)
  const {
    result: relayBalance,
    loading: balanceLoading,
    refresh: refreshBalance,
  } = useRelayBalance(
    Boolean(activeProvider?.default_relay && activeProvider?.has_api_key),
    activeProvider?.id || '',
    activeProvider?.base_url || '',
  )

  // 在用自定义供应商时，直接展开高级设置，方便管理供应商。
  useEffect(() => {
    if (providersLoaded && accountState === 'custom') setAdvancedOpen(true)
  }, [providersLoaded, accountState])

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
      .finally(() => setProvidersLoaded(true))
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

  async function openPortalKeys() {
    setRelayMessage('')
    try {
      await window.video2.app.openExternal(RELAY_KEYS_URL)
    } catch {
      setRelayMessage('无法打开浏览器，请复制中转网站地址手动打开')
    }
  }

  async function copyPortalUrl(url: string, setCopied: (copied: boolean) => void) {
    const ok = await copyPlainText(url)
    if (!ok) {
      setRelayMessage('复制失败，请手动复制中转网站地址')
      return
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  async function openPortalRegister() {
    setRelayMessage('')
    try {
      await window.video2.app.openExternal(RELAY_REGISTER_URL)
    } catch {
      setRelayMessage('无法打开浏览器，请复制注册地址手动打开')
    }
  }

  /**
   * 第一块的“登录 / 更换 API Key”：
   * 保存 Key 后自动拉取视频模型并全部启用（原来一个模型都没有时），填完 Key 就能直接创作。
   */
  async function submitAccountKey(mode: 'login' | 'change') {
    if (accountBusy) return
    const key = accountKey.trim()
    setAccountNotice('')
    setAccountError('')
    if (!key) {
      setAccountError('请先粘贴 API Key')
      return
    }
    setAccountBusy(true)
    try {
      await persistClient()
      const target = mode === 'change' ? activeProvider : defaultProvider
      const result = target
        ? await window.video2.api.updateProvider(target.id, { api_key: key })
        : await window.video2.api.createProvider({
            base_url: DEFAULT_PROVIDER_BASE_URL,
            api_key: key,
            model_ids: [],
            ref_mode: 'multi',
            provider_name: '卧龙AI',
            provider_type: 'newapi',
            activate: true,
          })
      let list = result.providers
      let saved = result.provider || list.find((item) => item.id === (target?.id || '')) || null
      const savedId = saved?.id || ''
      if (!savedId) throw new Error('保存供应商失败，请重试')
      // 之前启用的是别的供应商时，登录后要切到默认供应商。
      if (!saved?.active) {
        const activated = await window.video2.api.activateProvider(savedId)
        list = activated.providers
        saved = activated.provider || list.find((item) => item.id === savedId) || saved
      }
      setProviders(list)
      setAccountKey('')
      setChangingKey(false)
      notifyAccountChanged()

      const baseNotice = mode === 'change' ? 'API Key 已更新' : '登录成功'
      let notice = baseNotice
      if (!(saved?.model_ids || []).length) {
        try {
          const synced = await window.video2.api.syncProviderModels(savedId)
          const candidates = Array.isArray(synced.video_models) ? synced.video_models : []
          const allIds = candidates.map((item) => item.id)
          if (allIds.length > 0) {
            await window.video2.api.updateProvider(savedId, { model_ids: allIds })
            notice = `${baseNotice}，已自动启用 ${allIds.length} 个视频模型`
          } else {
            notice = `${baseNotice}，但没有可用的视频模型，请在高级设置里点「拉取模型」重试`
          }
        } catch (error) {
          notice = `${mode === 'change' ? 'API Key 已更新' : 'Key 已保存'}，但拉取模型失败：${errorText(error)}。请确认 Key 正确，或稍后在高级设置里点「拉取模型」重试`
        }
      }
      await loadProviders(savedId).catch(() => undefined)
      onModelsChanged?.()
      notifyBalanceChanged()
      setAccountNotice(notice)
    } catch (error) {
      setAccountError(errorText(error))
    } finally {
      setAccountBusy(false)
    }
  }

  async function switchToDefaultProvider() {
    if (!defaultProvider || accountBusy) return
    setAccountBusy(true)
    setAccountNotice('')
    setAccountError('')
    try {
      await window.video2.api.activateProvider(defaultProvider.id)
      await loadProviders(defaultProvider.id)
      notifyAccountChanged()
      onModelsChanged?.()
      setAccountNotice('已切换到卧龙AI默认供应商')
    } catch (error) {
      setAccountError(errorText(error))
    } finally {
      setAccountBusy(false)
    }
  }

  /** 退出登录：清掉当前供应商保存的 API Key（地址和已选模型保留），回到未登录状态。 */
  async function logoutAccount() {
    if (!activeProvider || accountBusy) return
    if (
      !window.confirm(
        '退出登录？会清除当前供应商保存的 API Key，供应商地址和已选模型保留；余额和充值要重新登录后才能查看。',
      )
    ) {
      return
    }
    setAccountBusy(true)
    setAccountNotice('')
    setAccountError('')
    try {
      const result = await window.video2.api.updateProvider(activeProvider.id, { clear_api_key: true })
      setProviders(result.providers)
      applyProvider(result.provider || result.providers.find((item) => item.id === activeProvider.id) || null)
      setChangingKey(false)
      setAccountKey('')
      notifyAccountChanged()
      onModelsChanged?.()
      setAccountNotice('已退出登录')
    } catch (error) {
      setAccountError(errorText(error))
    } finally {
      setAccountBusy(false)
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
      notifyAccountChanged()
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
      notifyAccountChanged()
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
      notifyAccountChanged()
      notifyBalanceChanged()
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
      notifyAccountChanged()
      notifyBalanceChanged()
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
          <p>登录账号、查看余额与充值；更多设置收在「高级设置」里。</p>
        </div>
      </div>

      <div className="settings-stack">
        {/* 第一块：账号与 API Key。普通用户只需要在这里填 Key。 */}
        {!providersLoaded ? (
          <div className="card form-card">
            <div className="section-title"><strong>账号与 API Key</strong></div>
            <div className="path-hint">正在读取账号…</div>
          </div>
        ) : accountState === 'default' && activeProvider ? (
          <div className="card form-card">
            <div className="section-title">
              <strong>账号与 API Key</strong>
              <span>登录后即可生成视频</span>
            </div>
            <div className="account-status">
              <div className="account-status-main">
                <strong>
                  {activeProvider.provider_name || '卧龙AI默认'}
                  <span className="provider-badge">已登录</span>
                </strong>
                <small>API Key 已保存{activeProvider.api_key_masked ? `（${activeProvider.api_key_masked}）` : ''}</small>
              </div>
              <div className="account-status-side">
                <small className={`balance-text${relayBalance?.ok ? '' : ' balance-text-muted'}`}>
                  余额：{balanceText(relayBalance, balanceLoading)}
                </small>
                <div className="account-status-ops">
                  <button className="secondary" onClick={() => setRechargeOpen(true)}>充值</button>
                  <button className="secondary" onClick={refreshBalance} disabled={balanceLoading}>
                    {balanceLoading ? '刷新中…' : '刷新'}
                  </button>
                </div>
              </div>
            </div>
            {changingKey ? (
              <>
                <label className="field">
                  <span>新的 API Key</span>
                  <input
                    type="password"
                    value={accountKey}
                    onChange={(event) => setAccountKey(event.target.value)}
                    placeholder={activeProvider.api_key_masked ? `已保存：${activeProvider.api_key_masked}，粘贴新的 Key 后保存` : '粘贴新的 API Key'}
                    autoComplete="off"
                    spellCheck={false}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void submitAccountKey('change')
                    }}
                  />
                </label>
                <div className="actions">
                  <button className="primary" onClick={() => void submitAccountKey('change')} disabled={accountBusy}>
                    {accountBusy ? '保存中…' : '保存新 Key'}
                  </button>
                  <button
                    className="secondary"
                    onClick={() => {
                      setChangingKey(false)
                      setAccountKey('')
                      setAccountError('')
                      setAccountNotice('')
                    }}
                    disabled={accountBusy}
                  >
                    取消
                  </button>
                </div>
              </>
            ) : (
              <div className="actions">
                <button
                  className="secondary"
                  onClick={() => {
                    setChangingKey(true)
                    setAccountError('')
                    setAccountNotice('')
                  }}
                  disabled={accountBusy}
                >
                  更换 API Key
                </button>
                <button className="secondary" onClick={() => void logoutAccount()} disabled={accountBusy}>
                  退出登录
                </button>
              </div>
            )}
            <div className="key-portal-links">
              <span>没有 Key？</span>
              <button type="button" className="link-button" onClick={() => void openPortalRegister()}>注册新账号</button>
              <span className="key-portal-sep">·</span>
              <button type="button" className="link-button" onClick={() => void openPortalKeys()}>去获取 API Key</button>
            </div>
            {accountNotice && <div className="message">{accountNotice}</div>}
            {accountError && <div className="error">{accountError}</div>}
          </div>
        ) : accountState === 'custom' ? (
          <div className="card form-card">
            <div className="section-title">
              <strong>账号与 API Key</strong>
              <span>当前使用自定义供应商</span>
            </div>
            <div className="account-status">
              <div className="account-status-main">
                <strong>
                  {activeProvider?.provider_name || '自定义供应商'}
                  <span className="provider-badge">已登录</span>
                </strong>
                <small>{activeProvider?.base_url || ''}</small>
              </div>
            </div>
            <div className="notice">
              当前使用的是自定义供应商，不支持在这里查看余额和兑换码充值。要用卧龙AI默认供应商，请在下方「高级设置 → 供应商」里启用或添加。
            </div>
            {accountNotice && <div className="message">{accountNotice}</div>}
            {accountError && <div className="error">{accountError}</div>}
            <div className="actions">
              {defaultProvider?.has_api_key && (
                <button className="primary" onClick={() => void switchToDefaultProvider()} disabled={accountBusy}>
                  改用卧龙AI默认
                </button>
              )}
              <button className="secondary" onClick={() => setAdvancedOpen(true)}>管理自定义供应商</button>
              <button className="secondary" onClick={() => void logoutAccount()} disabled={accountBusy}>
                退出登录
              </button>
            </div>
          </div>
        ) : (
          <div className="card form-card">
            <div className="section-title">
              <strong>账号与 API Key</strong>
              <span>登录后即可生成视频</span>
            </div>
            <label className="field">
              <span>API Key</span>
              <input
                type="password"
                value={accountKey}
                onChange={(event) => setAccountKey(event.target.value)}
                placeholder="粘贴你的 API Key（sk-t-...）"
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submitAccountKey('login')
                }}
              />
            </label>
            <div className="actions">
              <button className="primary" onClick={() => void submitAccountKey('login')} disabled={accountBusy}>
                {accountBusy ? '登录中…' : '保存并登录'}
              </button>
            </div>
            {accountNotice && <div className="message">{accountNotice}</div>}
            {accountError && <div className="error">{accountError}</div>}
            <div className="key-portal">
              <div className="key-portal-line">
                <span>还没有账号？</span>
                <button type="button" className="link-button" onClick={() => void openPortalRegister()}>
                  注册新账号
                </button>
                <span className="key-portal-sep">·</span>
                <span>已有账号？</span>
                <button type="button" className="link-button" onClick={() => void openPortalKeys()}>
                  去获取 API Key
                </button>
              </div>
              <details className="key-portal-more">
                <summary>打不开浏览器？复制网址</summary>
                <div className="key-portal-url">
                  <code>{RELAY_REGISTER_URL}</code>
                  <button type="button" className="link-button" onClick={() => void copyPortalUrl(RELAY_REGISTER_URL, setRegisterCopied)}>
                    {registerCopied ? '已复制' : '复制注册网址'}
                  </button>
                </div>
                <div className="key-portal-url">
                  <code>{RELAY_KEYS_URL}</code>
                  <button type="button" className="link-button" onClick={() => void copyPortalUrl(RELAY_KEYS_URL, setPortalCopied)}>
                    {portalCopied ? '已复制' : '复制网址'}
                  </button>
                </div>
              </details>
              <small>注册并登录后，在「API Keys」创建并复制 Key，回到这里粘贴并保存。</small>
            </div>
          </div>
        )}

        <button
          type="button"
          className={`advanced-toggle${advancedOpen ? ' open' : ''}`}
          onClick={() => setAdvancedOpen((value) => !value)}
          aria-expanded={advancedOpen}
        >
          <span>{advancedOpen ? '收起高级设置' : '高级设置'}</span>
          <small>{isMobileApp ? '自定义供应商、模型勾选、并发任务与日志' : '自定义供应商、模型勾选、并发任务、本地服务与日志'}</small>
        </button>

        {advancedOpen && (
          <>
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
                          <button className="link-button" onClick={() => setRechargeOpen(true)}>充值</button>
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
              <div className="field">
                <span>供应商类型</span>
                {isMobileApp ? (
                  <MobileOptionPicker
                    title="选择供应商类型"
                    value={providerType}
                    options={[
                      { value: 'newapi', label: '卧龙AI默认' },
                      { value: 'generic', label: '通用兼容（仅模型列表和视频提交）' },
                    ]}
                    onChange={(value) => setProviderType(value as 'newapi' | 'generic')}
                  />
                ) : (
                  <select value={providerType} onChange={(event) => setProviderType(event.target.value as 'newapi' | 'generic')}>
                    <option value="newapi">卧龙AI默认</option>
                    <option value="generic">通用兼容（仅模型列表和视频提交）</option>
                  </select>
                )}
              </div>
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
              {providerType === 'newapi' && !editingProvider?.default_relay && (
                <div className="key-portal">
                  <div className="key-portal-line">
                    <span>还没有默认 Key？</span>
                    <button type="button" className="link-button" onClick={() => void openPortalKeys()}>
                      点击登录中转网站获取默认 Key
                    </button>
                  </div>
                  <div className="key-portal-line">
                    <span>还没有账号？</span>
                    <button type="button" className="link-button" onClick={() => void openPortalRegister()}>
                      打开注册页注册新账号
                    </button>
                  </div>
                  <small>注册并登录后在「API Keys」创建并复制 Key，回到这里粘贴并保存。</small>
                </div>
              )}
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
                <strong>并发任务数</strong>
                <span>同时执行的视频任务，超出的自动排队</span>
              </div>
              <div className="field">
                <span>同时执行</span>
                {isMobileApp ? (
                  <MobileOptionPicker
                    title="选择并发任务数"
                    value={String(workerConcurrency)}
                    options={Array.from({ length: workerMax }, (_, index) => index + 1).map((value) => ({
                      value: String(value),
                      label: `${value} 个任务`,
                    }))}
                    onChange={(value) => void changeWorkerConcurrency(Number(value))}
                    disabled={busy}
                  />
                ) : (
                  <select
                    value={workerConcurrency}
                    onChange={(event) => void changeWorkerConcurrency(Number(event.target.value))}
                    disabled={busy}
                  >
                    {Array.from({ length: workerMax }, (_, index) => index + 1).map((value) => (
                      <option key={value} value={value}>{value} 个任务</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="path-hint">
                提交后由空闲并发位立即发给上游，不再按顺序一个个等。调小后正在执行的任务会跑完，新任务等出空位再发。
              </div>
              {workerMessage && <div className="message">{workerMessage}</div>}
            </div>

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
          </>
        )}
      </div>

      {rechargeOpen && (
        <RelayRechargeDialog
          balanceLabel={balanceLoading ? '刷新中…' : balanceText(relayBalance, balanceLoading)}
          onClose={() => setRechargeOpen(false)}
          onRefresh={refreshBalance}
        />
      )}
    </section>
  )
}
