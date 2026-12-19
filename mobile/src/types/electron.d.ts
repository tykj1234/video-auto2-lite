// 移动端不安装 electron，这里只给类型检查提供 preload 引用到的最小声明。
declare module 'electron' {
  export const contextBridge: {
    exposeInMainWorld: (key: string, value: unknown) => void
  }
  export const ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    on: (channel: string, listener: (...args: unknown[]) => void) => void
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => void
  }
  export const webUtils: {
    getPathForFile: (file: File) => string
  }
}
