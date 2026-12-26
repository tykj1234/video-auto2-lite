// 电脑版本机转写：运行库/语音包由本地后端按需下载，视频与音频只在本机处理。
import type {
  LocalAsrApi,
  LocalAsrJobSnapshot,
  LocalModelStatus,
  LocalProgress,
  LocalResolvedWork,
  LocalResult,
  LocalVideoResult,
} from '../../../shared/peerTranscribe'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForJob<T>(onProgress?: (progress: LocalProgress) => void): Promise<T> {
  for (;;) {
    const result = (await window.video2Peer.localAsrJob()) as { job: LocalAsrJobSnapshot | null }
    const job = result?.job
    if (!job) throw new Error('本机转写任务未启动')
    if (job.progress && onProgress) onProgress(job.progress)
    if (job.state === 'done') return job.result as T
    if (job.state === 'error') throw new Error(job.error || '本机转写失败')
    if (job.state === 'cancelled') throw new Error(job.error || '已取消')
    await sleep(300)
  }
}

export const localAsrApi: LocalAsrApi = {
  status: async () => (await window.video2Peer.localAsrStatus()) as LocalModelStatus,
  downloadModel: async (options, onProgress) => {
    await window.video2Peer.localAsrDownloadModel(options?.baseUrl || '')
    await waitForJob(onProgress)
    return (await window.video2Peer.localAsrStatus()) as LocalModelStatus
  },
  deleteModel: async () => {
    const result = (await window.video2Peer.localAsrDeleteModel()) as { ok?: boolean }
    return { ok: Boolean(result?.ok) }
  },
  transcribe: async (url, awemeId, onProgress) => {
    await window.video2Peer.localAsrTranscribe(url, awemeId || '')
    return waitForJob<LocalResult>(onProgress)
  },
  downloadVideo: async (url, awemeId, onProgress) => {
    await window.video2Peer.localAsrDownloadVideo(url, awemeId || '')
    return waitForJob<LocalVideoResult>(onProgress)
  },
  resolveLink: async (url, awemeId) => {
    const result = (await window.video2Peer.localAsrResolve(url, awemeId || '')) as { work?: LocalResolvedWork }
    if (!result?.work) throw new Error('本机解析没有返回作品信息')
    return result.work
  },
  cancel: async () => {
    const result = (await window.video2Peer.localAsrCancel()) as { ok?: boolean }
    return { ok: Boolean(result?.ok) }
  },
}

/** 打开语音包所在目录，方便用户自行清理磁盘。 */
export function openLocalAsrDir(dir: string): Promise<string> {
  return window.video2Peer.localAsrOpenDir(dir) as Promise<string>
}
