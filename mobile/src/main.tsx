import React from 'react'
import ReactDOM from 'react-dom/client'
import MobileShell from './MobileShell'
import '../../client/src/renderer/src/styles.css'
import './styles-mobile.css'
import { installBridge } from './bridge'

// 移动端打标：复用的设置/关于页按安卓端分支渲染（桌面端不受影响）。
window.__wolongMobile = true

installBridge()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MobileShell />
  </React.StrictMode>,
)
