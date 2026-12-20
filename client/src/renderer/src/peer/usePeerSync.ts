import { useSyncExternalStore } from 'react'
import { onPeerSyncStateChange, peerSyncState, type PeerSyncState } from './core/peerSync'

/** 订阅同行监控的同步状态（正在逐个同步的账号、是否批量同步中），变化时触发重渲染。 */
export function usePeerSyncState(): PeerSyncState {
  return useSyncExternalStore(onPeerSyncStateChange, peerSyncState, peerSyncState)
}
