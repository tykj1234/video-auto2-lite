// 首页版块化配置：每个版块列出功能入口，后续加功能只改这份数据即可。
import type { SubRoute, Tab } from './routes'

export type HomeAction =
  | { type: 'tab'; tab: Tab }
  | { type: 'sub'; route: SubRoute }

export interface HomeItem {
  id: string
  label: string
  desc: string
  icon: string
  badge?: string
  tint?: 'cyan' | 'blue' | 'teal' | 'indigo' | 'amber'
  action: HomeAction
}

export interface HomeSection {
  id: string
  title: string
  subtitle: string
  items: HomeItem[]
}

export const HOME_SECTIONS: HomeSection[] = [
  {
    id: 'create',
    title: '创作工坊',
    subtitle: '参考图 + 提示词，一键生成 AI 视频',
    items: [
      {
        id: 'video-create',
        label: '视频创作',
        desc: '上传参考素材，选模型生成',
        icon: 'video',
        badge: 'HOT',
        tint: 'cyan',
        action: { type: 'tab', tab: 'create' },
      },
      {
        id: 'my-tasks',
        label: '我的作品',
        desc: '查看任务进度与成片',
        icon: 'film',
        tint: 'blue',
        action: { type: 'tab', tab: 'tasks' },
      },
      {
        id: 'provider-settings',
        label: '供应商与模型',
        desc: '配置供应商 Key、模型与并发',
        icon: 'settings',
        tint: 'indigo',
        action: { type: 'sub', route: { name: 'settings' } },
      },
      {
        id: 'rights',
        label: '作品权属',
        desc: '生成内容权属与使用说明',
        icon: 'shield',
        tint: 'teal',
        action: { type: 'sub', route: { name: 'rights' } },
      },
    ],
  },
  {
    id: 'peer',
    title: '同行监控',
    subtitle: '监控对标账号爆款，提取文案一键改写',
    items: [
      {
        id: 'peer-home',
        label: '同行监控',
        desc: '监控账号与作品数据总览',
        icon: 'radar',
        badge: 'NEW',
        tint: 'cyan',
        action: { type: 'sub', route: { name: 'peer', view: 'home' } },
      },
      {
        id: 'peer-add',
        label: '添加对标',
        desc: '粘贴视频链接或输入抖音号',
        icon: 'plus',
        badge: 'HOT',
        tint: 'blue',
        action: { type: 'sub', route: { name: 'peer', view: 'add' } },
      },
      {
        id: 'peer-search',
        label: '搜爆款',
        desc: '按关键词搜抖音热门作品',
        icon: 'search',
        badge: 'NEW',
        tint: 'indigo',
        action: { type: 'sub', route: { name: 'peer', view: 'search' } },
      },
      {
        id: 'peer-rewrite',
        label: '爆款改写',
        desc: '粘贴抖音链接，提取文案校对改写',
        icon: 'magic',
        badge: 'NEW',
        tint: 'amber',
        action: { type: 'sub', route: { name: 'peer', view: 'rewrite' } },
      },
      {
        id: 'peer-accounts',
        label: '监控账号',
        desc: '同步作品、管理已监控账号',
        icon: 'users',
        tint: 'teal',
        action: { type: 'sub', route: { name: 'peer', view: 'accounts' } },
      },
      {
        id: 'peer-settings',
        label: '监控设置',
        desc: '每日自动同步与计费说明',
        icon: 'settings',
        tint: 'amber',
        action: { type: 'sub', route: { name: 'peer', view: 'settings' } },
      },
    ],
  },
  {
    id: 'service',
    title: '我的服务',
    subtitle: '版本更新与更多',
    items: [
      {
        id: 'about',
        label: '关于与更新',
        desc: '检查新版本、自动更新',
        icon: 'info',
        tint: 'indigo',
        action: { type: 'sub', route: { name: 'about' } },
      },
    ],
  },
]

export interface MeMenuItem {
  id: string
  label: string
  desc: string
  icon: string
  action: HomeAction
}

export interface MeMenuGroup {
  title: string
  items: MeMenuItem[]
}

export const ME_MENU: MeMenuGroup[] = [
  {
    title: '创作与服务',
    items: [
      {
        id: 'settings',
        label: '供应商与模型',
        desc: '供应商地址、API Key、并发任务与缓存',
        icon: 'settings',
        action: { type: 'sub', route: { name: 'settings' } },
      },
      {
        id: 'rights',
        label: '作品权属',
        desc: '生成作品权属协议与使用规则',
        icon: 'shield',
        action: { type: 'sub', route: { name: 'rights' } },
      },
      {
        id: 'about',
        label: '关于与更新',
        desc: '版本信息、检查更新与发布页',
        icon: 'info',
        action: { type: 'sub', route: { name: 'about' } },
      },
    ],
  },
  {
    title: '同行监控',
    items: [
      {
        id: 'peer-home',
        label: '同行监控',
        desc: '监控账号、同步作品与 AI 改写',
        icon: 'radar',
        action: { type: 'sub', route: { name: 'peer', view: 'home' } },
      },
      {
        id: 'peer-search',
        label: '搜爆款',
        desc: '按关键词搜抖音热门作品',
        icon: 'search',
        action: { type: 'sub', route: { name: 'peer', view: 'search' } },
      },
      {
        id: 'peer-rewrite',
        label: '爆款改写',
        desc: '粘贴抖音链接，提取文案校对改写',
        icon: 'magic',
        action: { type: 'sub', route: { name: 'peer', view: 'rewrite' } },
      },
      {
        id: 'peer-accounts',
        label: '监控账号管理',
        desc: '同步、删除已监控的对标账号',
        icon: 'users',
        action: { type: 'sub', route: { name: 'peer', view: 'accounts' } },
      },
      {
        id: 'peer-settings',
        label: '监控设置',
        desc: '每日自动同步与计费说明',
        icon: 'settings',
        action: { type: 'sub', route: { name: 'peer', view: 'settings' } },
      },
    ],
  },
]
