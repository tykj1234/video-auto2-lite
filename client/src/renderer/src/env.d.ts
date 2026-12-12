/// <reference types="vite/client" />

import type { Video2Api } from '../../preload'

declare global {
  interface Window {
    video2: Video2Api
  }
}

export {}
