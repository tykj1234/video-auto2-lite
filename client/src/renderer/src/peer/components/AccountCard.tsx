// 左栏监控账号卡片：头像、数据、同步和删除（删除需二次确认）。
import { Icon } from '../icons'
import { Avatar } from './Avatar'
import { StatusBadge } from './StatusBadge'
import type { PeerAccount } from '../../../../shared/peerTypes'
import { formatCount } from '../../../../shared/peerPure'

export function AccountCard({
  account,
  busy,
  active,
  onOpen,
  onSync,
  onDelete,
  confirmDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  account: PeerAccount
  busy: boolean
  active?: boolean
  onOpen: () => void
  onSync: () => void
  onDelete?: () => void
  confirmDelete?: boolean
  onConfirmDelete?: () => void
  onCancelDelete?: () => void
}) {
  return (
    <div className={active ? 'p-acc active' : 'p-acc'}>
      <button className="p-acc-main" onClick={onOpen}>
        <Avatar url={account.avatar_url} name={account.nickname} size={46} />
        <span className="p-acc-info">
          <span className="p-acc-name">
            {account.nickname || '未命名账号'}
            {account.new_count > 0 && <span className="p-badge new">新 {account.new_count}</span>}
          </span>
          <span className="p-acc-meta">
            {account.unique_id ? `@${account.unique_id}` : account.platform_uid ? `UID ${account.platform_uid}` : '—'}
            {' · '}粉丝 {formatCount(account.follower_count)}
            {' · '}作品 {account.video_count || 0}
            {(account.aweme_count || 0) > (account.video_count || 0) ? ` / 共 ${formatCount(account.aweme_count)}` : ''}
          </span>
          <span className="p-acc-meta">
            <StatusBadge status={account.status} />
            <span className="p-acc-time">上次同步 {account.last_sync_at || '—'}</span>
          </span>
          {account.last_error && <span className="p-acc-error">{account.last_error.slice(0, 80)}</span>}
        </span>
      </button>
      <div className="p-acc-ops">
        {confirmDelete ? (
          <>
            <button className="p-op danger" onClick={onConfirmDelete}>确认删除</button>
            <button className="p-op" onClick={onCancelDelete}>取消</button>
          </>
        ) : (
          <>
            <button className="p-op" onClick={onSync} disabled={busy || account.status === 'syncing'}>
              <Icon name="sync" size={14} />
              {busy || account.status === 'syncing' ? '同步中' : '同步'}
            </button>
            <button className="p-op" onClick={onOpen}>作品</button>
            {onDelete && (
              <button className="p-op danger" onClick={onDelete}>
                <Icon name="trash" size={14} />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
