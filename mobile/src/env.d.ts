/// <reference types="vite/client" />

import type { Video2Api } from '../../client/src/preload'
import type { RelayRedeemResult } from '../../client/src/shared/types'
import type { PeerApi } from './core/peer'
import type { LocalAsrApi } from './core/localTranscribe'
import type { KeepAliveApi } from './core/keepAlive'

declare global {
  interface Window {
    video2: Video2Api & { peer: PeerApi; localAsr: LocalAsrApi; keepAlive: KeepAliveApi }
    /** 与电脑版同名的补充通道：兑换码充值、保存图片到相册。 */
    video2Peer?: {
      relayRedeem(code: string): Promise<RelayRedeemResult>
      saveImage?(dataUrl: string, name: string): Promise<{ ok: boolean; path?: string; error?: string }>
      /** 把本机下载的原视频转成创作页可上传的路径（mem://...）。 */
      prepareReferenceVideo?(path: string, filename?: string): Promise<string>
    }
    /** 移动端入口打标：让复用的设置/关于页始终按安卓端分支渲染。 */
    __wolongMobile?: boolean
  }
}

export {}
