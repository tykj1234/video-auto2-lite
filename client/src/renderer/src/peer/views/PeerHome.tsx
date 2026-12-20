// 同行监控总览（右侧内容区默认视图；账号列表在左栏常驻）。
import { useEffect, useState } from 'react'
import { Icon } from '../icons'
import { peer } from '../peerApi'
import { PEER_CHANGED_EVENT, type PeerRoute } from '../peerUi'
import { PeerHeader } from '../components/PeerHeader'

export function PeerHome({
  onPush,
  onOpenProviderSettings,
}: {
  onPush: (route: PeerRoute) => void
  onOpenProviderSettings: () => void
}) {
  const [stats, setStats] = useState({ accounts: 0, works: 0, new_works: 0 })
  const [relayReady, setRelayReady] = useState(true)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [next, accounts] = await Promise.all([peer.stats(), peer.accounts()])
        if (!alive) return
        setStats(next)
        setRelayReady(accounts.relay_ready)
      } catch {
        // 统计只是辅助信息，失败不打扰。
      } finally {
        if (alive) setLoading(false)
      }
    }
    void load()
    const onSynced = () => void load()
    // 每日自动同步用 peer-synced，手动同步/删除账号/标记已读用 peer-changed，两种都要跟着刷新统计。
    window.addEventListener('video2:peer-synced', onSynced)
    window.addEventListener(PEER_CHANGED_EVENT, onSynced)
    return () => {
      alive = false
      window.removeEventListener('video2:peer-synced', onSynced)
      window.removeEventListener(PEER_CHANGED_EVENT, onSynced)
    }
  }, [])

  return (
    <div className="m-page m-peer">
      <PeerHeader
        title="总览"
        subtitle="监控账号与作品数据一览"
        right={(
          <button className="m-head-btn text" onClick={() => onPush({ view: 'settings' })}>
            <Icon name="settings" size={16} />
            监控设置
          </button>
        )}
      />

      {!relayReady && (
        <div className="p-banner">
          <div>
            <strong>未配置供应商</strong>
            <p>同行监控通过供应商数据接口获取作品数据（按次计费），请先配置供应商与 API Key。</p>
          </div>
          <button className="primary" onClick={onOpenProviderSettings}>去配置</button>
        </div>
      )}

      <div className="p-stat-grid">
        <div className="p-stat"><strong>{loading ? '…' : stats.accounts}</strong><span>监控账号</span></div>
        <div className="p-stat"><strong>{loading ? '…' : stats.works}</strong><span>监控作品</span></div>
        <div className="p-stat"><strong>{loading ? '…' : stats.new_works}</strong><span>新作品</span></div>
      </div>

      <div className="p-quick">
        <button className="p-quick-main" onClick={() => onPush({ view: 'add' })}>
          <span className="p-quick-icon"><Icon name="plus" size={22} /></span>
          <span className="p-quick-text">
            <strong>添加对标</strong>
            <small>粘贴抖音视频链接/口令，或输入抖音号</small>
          </span>
          <Icon name="chevron" size={18} className="p-quick-arrow" />
        </button>
        <div className="p-quick-row">
          <button onClick={() => onPush({ view: 'search' })}>
            <Icon name="search" size={18} />
            <span>搜爆款</span>
            <em>按关键词</em>
          </button>
        </div>
      </div>

      <div className="p-steps">
        <div className="p-step">
          <span>1</span>
          <div>
            <strong>添加对标账号</strong>
            <p>粘贴抖音视频分享链接或输入抖音号，解析后自动同步最近作品。</p>
          </div>
        </div>
        <div className="p-step">
          <span>2</span>
          <div>
            <strong>查看作品与文案</strong>
            <p>按点赞、评论、收藏排序，点开作品查看详情，填写或粘贴口播文案。</p>
          </div>
        </div>
        <div className="p-step">
          <span>3</span>
          <div>
            <strong>AI 校对与改写</strong>
            <p>用当前供应商的对话模型校对文案、生成多条改写版本，一键带入创作页制作视频。</p>
          </div>
        </div>
      </div>

      <div className="p-tip">数据接口按次计费：单个账号同步 ¥0.10/次；「全部同步」走批量接口（每批最多 20 个账号），按成功账号数计费，失败账号不扣费。AI 校对/改写按对话模型 token 计费。</div>
    </div>
  )
}
