// 账号同步状态徽标。
import { STATUS_TEXT } from '../peerUi'
import type { PeerAccountStatus } from '../../../../shared/peerTypes'

export function StatusBadge({ status }: { status: PeerAccountStatus }) {
  return <span className={`p-badge ${status}`}>{STATUS_TEXT[status] || status}</span>
}
