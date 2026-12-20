// 同行监控对界面暴露的接口。形状与手机版的 window.video2.peer 一致，
// 电脑版直接在渲染层调用，不经过预加载通道。
import type {
  PeerAccount,
  PeerCard,
  PeerResolveResult,
  PeerRewrite,
  PeerSearchOptions,
  PeerSearchResult,
  PeerSettings,
  PeerSyncAllResult,
  PeerSyncProgress,
  PeerSyncResult,
  PeerTranscript,
  PeerWork,
  PeerWorksQuery,
} from '../../../shared/peerTypes'
import type { ChatUsage } from '../../../shared/peerPure'
import {
  addPeerAccount,
  deletePeerAccount,
  listPeerAccounts,
  markPeerAccountRead,
  resolvePeerLink,
} from './core/peerAccounts'
import { proofreadPeerText, rewritePeerWork } from './core/peerChat'
import {
  checkDailyPeerSync,
  loadPeerSettings,
  savePeerSettings,
} from './core/peerSettings'
import { syncAllPeerAccounts, syncPeerAccount } from './core/peerSync'
import {
  getPeerWorkDetail,
  importPeerWork,
  listPeerWorks,
  peerStats,
  savePeerTranscript,
  searchPeerHot,
} from './core/peerWorks'

export interface PeerApi {
  settings(): Promise<PeerSettings>
  saveSettings(patch: Partial<PeerSettings>): Promise<PeerSettings>
  resolve(link: string): Promise<PeerResolveResult>
  accounts(): Promise<{ items: PeerAccount[]; max_accounts: number; relay_ready: boolean }>
  addAccount(card: PeerCard): Promise<{ existed: boolean; id: string }>
  deleteAccount(id: string): Promise<{ ok: boolean }>
  syncAccount(id: string, page?: number): Promise<PeerSyncResult>
  syncAll(onProgress?: (progress: PeerSyncProgress) => void): Promise<PeerSyncAllResult>
  works(accountId: string, query?: PeerWorksQuery): Promise<{ items: PeerWork[]; total: number; page: number; size: number }>
  markRead(accountId: string): Promise<{ ok: boolean }>
  detail(awemeId: string): Promise<{ video: PeerWork; transcript: PeerTranscript | null; rewrites: PeerRewrite[] }>
  saveTranscript(awemeId: string, text: string): Promise<PeerTranscript>
  importWork(work: PeerWork): Promise<PeerWork>
  proofread(text: string): Promise<{ text: string; model: string; usage: ChatUsage | null; cost: number | null }>
  rewrite(awemeId: string, options?: { count?: number }): Promise<{ items: PeerRewrite[]; model: string; usage: ChatUsage | null; cost: number | null }>
  search(keyword: string, options?: PeerSearchOptions): Promise<PeerSearchResult>
  stats(): Promise<{ accounts: number; works: number; new_works: number }>
  checkDailySync(): Promise<{ ran: boolean; ok_count?: number; fail_count?: number; reason?: string }>
}

export const peer: PeerApi = {
  settings: async () => loadPeerSettings(),
  saveSettings: async (patch) => savePeerSettings(patch),
  resolve: (link) => resolvePeerLink(link),
  accounts: () => listPeerAccounts(),
  addAccount: (card) => addPeerAccount(card),
  deleteAccount: (id) => deletePeerAccount(id),
  syncAccount: (id, page) => syncPeerAccount(id, page),
  syncAll: (onProgress) => syncAllPeerAccounts(onProgress),
  works: (accountId, query) => listPeerWorks(accountId, query),
  markRead: (accountId) => markPeerAccountRead(accountId),
  detail: (awemeId) => getPeerWorkDetail(awemeId),
  saveTranscript: (awemeId, text) => savePeerTranscript(awemeId, text),
  importWork: (work) => importPeerWork(work),
  proofread: (text) => proofreadPeerText(text),
  rewrite: (awemeId, options) => rewritePeerWork(awemeId, options),
  search: (keyword, options) => searchPeerHot(keyword, options),
  stats: () => peerStats(),
  checkDailySync: () => checkDailyPeerSync(),
}
