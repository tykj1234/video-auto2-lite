import { useSyncExternalStore } from 'react'
import { onPeerEnvChange, peerEnvVersion } from './peerEnv'

/** 订阅同行监控运行环境（当前供应商 / 模型目录）的变化，变化时触发重渲染。 */
export function usePeerEnvVersion(): number {
  return useSyncExternalStore(onPeerEnvChange, peerEnvVersion, peerEnvVersion)
}
