// 设置页（两端共用）：服务连接、供应商与模型等设置。
import { useEffect, useState } from 'react'
import type { ClientSettings, ProviderProfile, RelayModel } from '../../../shared/types'
import { copyPlainText, isMobileClient, errorText } from './common'
import { modelTagsText, modelStatsText } from './modelLabels'
import { useRelayBalance, balanceText } from './relayBalance'
import { RelayRechargeDialog } from './RelayRechargeDialog'
import { DEFAULT_RELAY_BASE_URL, RELAY_KEYS_URL, RELAY_REGISTER_URL } from './siteLinks'

// 官方默认供应商，添加供应商时地址默认就填好，不用客户自己想。
const DEFAULT_PROVIDER_BASE_URL = DEFAULT_RELAY_BASE_URL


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
  const [rechargeOpen, setRechargeOpen] = useState(false)
  const [portalCopied, setPortalCopied] = useState(false)
  const [registerCopied, setRegisterCopied] = useState(false)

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
          {providerType === 'newapi' && (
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

      {rechargeOpen && (
        <RelayRechargeDialog
          balanceLabel={balanceLoading ? '刷新中…' : balanceText(relayBalance, balanceLoading)}
          onClose={() => setRechargeOpen(false)}
          onSuccess={() => refreshBalance()}
          onRefresh={refreshBalance}
        />
      )}
    </section>
  )
}
