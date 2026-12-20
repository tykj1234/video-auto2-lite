/// <reference types="vite/client" />

import type { Video2Api, Video2PeerApi } from '../../preload'

declare global {
  interface Window {
    video2: Video2Api
    // 同行监控专用通道，与 video2 分开暴露（见 preload）。
    video2Peer: Video2PeerApi
  }
}

export {}
