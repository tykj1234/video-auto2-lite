// 监控设置（右侧内容区）。
import { useEffect, useState } from 'react'
import { Icon } from '../icons'
import { localAsrApi, openLocalAsrDir } from '../localAsr'
import { peer } from '../peerApi'
import { errorText } from '../peerUi'
import { PeerHeader } from '../components/PeerHeader'
import { dateText } from '../../../../shared/peerPure'
import { formatBytes, localErrorHint, localProgressText, type LocalModelStatus, type LocalProgress } from '../../../../shared/peerTranscribe'

export function PeerSettings({
  onBack,
  onToast,
  onOpenProviderSettings,
}: {
  onBack: () => void
  onToast: (message: string) => void
  onOpenProviderSettings: () => void
}) {
  const [autoSync, setAutoSync] = useState(false)
  const [lastAutoSync, setLastAutoSync] = useState('')
  const [providerName, setProviderName] = useState('')
  const [providerBase, setProviderBase] = useState('')
  const [relayReady, setRelayReady] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [model, setModel] = useState<LocalModelStatus | null>(null)
  const [modelProgress, setModelProgress] = useState<LocalProgress | null>(null)
  const [downloadingModel, setDownloadingModel] = useState(false)
  const [deletingModel, setDeletingModel] = useState(false)
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        const [settings, relay, localModel] = await Promise.all([
          peer.settings(),
          window.video2.api.relaySettings(),
          localAsrApi.status(),
        ])
        setAutoSync(Boolean(settings.auto_sync))
        setLastAutoSync(settings.last_auto_sync_date || '')
        setProviderName(relay.provider_name || '')
        setProviderBase(relay.base_url || '')
        setRelayReady(Boolean(relay.has_api_key))
        setModel(localModel)
      } catch {
        // 读取失败按默认展示。
      } finally {
        setLoaded(true)
      }
    })()
  }, [])

  async function downloadModel() {
    if (downloadingModel) return
    setDownloadingModel(true)
    setLocalError('')
    setModelProgress(null)
    try {
      const status = await localAsrApi.downloadModel(undefined, (next) => setModelProgress(next))
      setModel(status)
      onToast('离线语音包已就绪，可在作品详情页本机提取文案')
    } catch (error) {
      const hint = localErrorHint(errorText(error))
      setLocalError(hint)
      onToast(`下载离线语音包失败：${hint}`)
    } finally {
      setDownloadingModel(false)
      setModelProgress(null)
    }
  }

  async function removeModel() {
    if (deletingModel || downloadingModel) return
    setDeletingModel(true)
    setLocalError('')
    try {
      await localAsrApi.deleteModel()
      setModel(await localAsrApi.status())
      onToast('离线语音包已删除')
    } catch (error) {
      onToast(`删除失败：${errorText(error)}`)
    } finally {
      setDeletingModel(false)
    }
  }

  async function toggleAutoSync() {
    const next = !autoSync
    setAutoSync(next)
    try {
      const saved = await peer.saveSettings({ auto_sync: next })
      setAutoSync(Boolean(saved.auto_sync))
      setLastAutoSync(saved.last_auto_sync_date || '')
      // 当天 08:00 之后才打开开关时，当天记为已跑，实际从明天 08:00 开始，提示里说清楚。
      const alreadyToday = saved.last_auto_sync_date === dateText(new Date())
      onToast(next
        ? alreadyToday
          ? '已开启每日 08:00 自动同步：今天 08:00 已过，从明天 08:00 开始执行（会产生少量供应商数据接口费用）'
          : '已开启每日 08:00 自动同步（会产生少量供应商数据接口费用）'
        : '已关闭每日 08:00 自动同步')
    } catch (error) {
      setAutoSync(!next)
      onToast(`设置失败：${errorText(error)}`)
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader title="监控设置" subtitle="供应商数据接口 · 每日自动同步与计费说明" onBack={onBack} />

      <div className="m-card p-form">
        <div className="p-switch-row">
          <div className="p-switch-text">
            <strong>每日 08:00 自动同步</strong>
            <span>开启后每天 8 点自动同步全部监控账号；软件未打开时会在当天再次打开后补跑一次。</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            className={`p-switch${autoSync ? ' on' : ''}`}
            onClick={() => void toggleAutoSync()}
          >
            <span />
          </button>
        </div>
        <p className="p-fee-hint">
          开启后每次同步会调用供应商数据接口，按成功账号数计费（¥0.10/成功账号），失败不扣费；会产生少量费用，具体以供应商价格为准。
        </p>
        {lastAutoSync && <p className="p-hint">最近自动同步日期：{lastAutoSync}</p>}
      </div>

      <div className="m-card p-form">
        <div className="p-block-head">
          <strong>本机离线语音包</strong>
          <span className={`p-chip ${model?.installed ? 'ok' : ''}`}>
            {!model ? '检查中…' : !model.supported ? '当前环境不支持' : model.installed ? '已安装' : '未安装'}
          </span>
        </div>
        {model?.installed ? (
          <>
            <p className="p-provider-line">{model.model || 'SenseVoice int8'} · {formatBytes(model.model_size)}</p>
            <p className="p-hint">
              作品详情页可点「本机提取文案」：视频下载、抽音频、语音识别全部在本机完成，不上传视频/音频，不消耗供应商流量，也不产生接口费用。
            </p>
            {(model.root_dir || model.model_dir) && (
              <p className="p-hint">
                存放目录：{model.root_dir || model.model_dir}{' '}
                <button type="button" className="link-button" onClick={() => void openLocalAsrDir(model.root_dir || model.model_dir)}>打开目录</button>
              </p>
            )}
            <button className="secondary p-full-btn" onClick={() => void removeModel()} disabled={deletingModel || downloadingModel}>
              <Icon name="trash" size={15} />{deletingModel ? '删除中…' : '删除离线语音包'}
            </button>
          </>
        ) : (
          <>
            <p className="p-hint">
              首次使用需下载离线运行库和 SenseVoice int8 语音包（合计约 300MB，支持断点续传）；下载后视频解析、下载、语音识别全部在本机运行，不占供应商流量、不产生接口费用。
            </p>
            {downloadingModel ? (
              <div className="p-progress">
                <div className="p-progress-head">
                  <span>{modelProgress ? localProgressText(modelProgress) : '正在下载离线语音包…'}</span>
                  <span>{Math.round(modelProgress?.percent || 0)}%</span>
                </div>
                <div className="p-progress-bar">
                  <span style={{ width: `${Math.max(0, Math.min(100, Math.round(modelProgress?.percent || 0)))}%` }} />
                </div>
                <p className="p-hint">中断后再次点击可继续下载（支持断点续传）。</p>
              </div>
            ) : (
              <button className="secondary p-full-btn" onClick={() => void downloadModel()} disabled={!model?.supported}>
                <Icon name="radar" size={15} />
                {model?.supported ? '下载离线语音包（约 300MB）' : '当前环境不支持下载'}
              </button>
            )}
            {localError && <div className="p-error">{localError}</div>}
          </>
        )}
      </div>

      <div className="m-card p-form">
        <div className="p-block-head">
          <strong>供应商数据接口</strong>
          <span className={`p-chip ${relayReady ? 'ok' : ''}`}>
            {loaded ? (relayReady ? '已就绪' : '未配置') : '检查中…'}
          </span>
        </div>
        {relayReady ? (
          <>
            <p className="p-provider-line">{providerName || '当前供应商'}{providerBase ? ` · ${providerBase}` : ''}</p>
            <p className="p-hint">数据接口与 AI 改写共用当前启用的供应商 Key，费用从供应商余额按次扣除，无需单独配置上游数据 Key。</p>
          </>
        ) : (
          <>
            <p className="p-hint">还没有配置供应商和 API Key，同行监控与 AI 改写都无法使用。</p>
            <button className="primary p-full-btn" onClick={onOpenProviderSettings}>去配置供应商与模型</button>
          </>
        )}
      </div>

      <div className="m-card p-detail-block">
        <div className="p-block-head"><strong>使用说明</strong></div>
        <ul className="p-notes">
          <li>同行监控走供应商数据接口（/v1/data/douyin/*），统一 ¥0.10/次、只成功才扣费；上游未收录、参数错误、余额不足都不扣费。</li>
          <li>批量同步每批最多 20 个账号，按成功账号数计费；失败账号单独重试不会重复扣已成功的账号。</li>
          <li>单账号每次最多拉取最近 50 条作品，可用 page 逐页加载（每页各 ¥0.10）；最多监控 50 个账号。</li>
          <li>AI 改写使用同一供应商的对话模型，按模型计费；API Key 只保存在本机，不会上传到卧龙服务器。</li>
          <li>文案提取：可先下载离线语音包在本机转写口播，也可以手动粘贴文案；只有 AI 校对/改写时发送文字到供应商。</li>
        </ul>
      </div>
    </div>
  )
}
