// 两端共用的页面都在 pages/ 里。这个文件只负责转出：安卓版的 mobile/src/MobileShell.tsx 按原路径引用，电脑版直接引用 pages/。
export { AboutPage } from './pages/AboutPage'
export { CreatePage } from './pages/CreatePage'
export { RightsPage } from './pages/RightsPage'
export { SettingsPage } from './pages/SettingsPage'
export { TasksPage } from './pages/TasksPage'
