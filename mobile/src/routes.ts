// 移动端路由类型：底部 4 个一级 Tab + 二级页栈。
export type Tab = 'home' | 'create' | 'tasks' | 'me'

export type PeerView = 'home' | 'add' | 'accounts' | 'works' | 'detail' | 'search' | 'rewrite' | 'settings'

export type SubRoute =
  | { name: 'peer'; view: PeerView; accountId?: string; awemeId?: string }
  | { name: 'settings' }
  | { name: 'rights' }
  | { name: 'about' }
