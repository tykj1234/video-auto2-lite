// 电脑版本机转写占位：语音识别原生组件放到下一版。接口形状与手机版保持一致，届时只替换这里的实现。
import {
  LOCAL_UNSUPPORTED_TEXT,
  type LocalAsrApi,
  type LocalModelStatus,
} from '../../../shared/peerTranscribe'

function unsupportedStatus(): LocalModelStatus {
  return {
    supported: false,
    installed: false,
    model_size: 0,
    model_dir: '',
    busy: false,
    engine: '',
    model: '',
  }
}

async function unsupported(): Promise<never> {
  throw new Error(LOCAL_UNSUPPORTED_TEXT)
}

export const localAsrApi: LocalAsrApi = {
  status: async () => unsupportedStatus(),
  downloadModel: async () => unsupported(),
  deleteModel: async () => ({ ok: false }),
  transcribe: async () => unsupported(),
  cancel: async () => ({ ok: false }),
}
