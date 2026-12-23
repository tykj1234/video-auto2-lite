# 安卓版本机构建 APK（卧龙AI）

> 适用：在 Windows 本机（PowerShell 5）构建 `mobile` 安卓版 release APK，并可选安装到真机验证。
> 发布到 Gitee / GitHub 见 [构建与发布方法.md](./构建与发布方法.md) 第 11 节。
> 在别的窗口里可以直接说：**按 `docs/安卓版本机构建APK.md` 构建 `<版本号>`**。

## 0. 环境（已配置好，一般不用改）

- 仓库：`D:\自动化任务\video2`
- Node / npm：`mobile\node_modules` 已安装
- JDK 21：`E:\AIDev\jdk21\jdk-21.0.11+10`
- Android SDK：`E:\AIDev\android-sdk`
- adb：`E:/AIDev/android-sdk/platform-tools/adb.exe`
- 真机：华为 ANA-AN00（Android 12，arm64）
- 签名：`mobile/android/app/build.gradle` 已配好 release keystore（`video2-release.keystore`）
- 本机语音运行时：`mobile/android/app/libs/sherpa-onnx-2.0.4.aar`（只保留 arm64-v8a，APK 约 42–43MB）

## 1. 改版本号（每次构建新版本才需要）

同步改 4 处，缺一处更新检查就会异常：

1. `mobile/package.json` 的 `"version"`
2. `mobile/package-lock.json` 顶层和 `packages[""]` 里的 `"version"`（两处）
3. `mobile/src/core/version.ts` 的 `APP_VERSION`
4. `mobile/android/app/build.gradle` 的 `versionCode`（每次 +1）和 `versionName`（同版本号）

## 2. 构建前检查（建议）

```powershell
cd D:\自动化任务\video2\mobile
npm run test:core
npm run type-check
```

期望：单测全过、`tsc` 0 错误。

## 3. 构建前端并同步到安卓工程

```powershell
cd D:\自动化任务\video2\mobile
npm run build
npx cap sync android
```

（或直接 `npm run cap:sync`，等价于上面两步）

## 4. 编译 release APK

```powershell
cd D:\自动化任务\video2\mobile\android
$env:JAVA_HOME = 'E:\AIDev\jdk21\jdk-21.0.11+10'
$env:ANDROID_HOME = 'E:\AIDev\android-sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
& .\gradlew.bat assembleRelease
```

- 产物：`mobile\android\app\build\outputs\apk\release\app-release.apk`
- 成功标志：`BUILD SUCCESSFUL`；APK 约 **43MB**（`43,346,xxx` 字节），只含 `arm64-v8a`
- PowerShell 5 里**不要用 `cmd /c`**（会被安全策略拦截），直接 `& .\gradlew.bat ...`
- 增量编译约 20–30 秒；清缓存/首次编译约 1 分钟

## 5. 归档产物

```powershell
Copy-Item 'D:\自动化任务\video2\mobile\android\app\build\outputs\apk\release\app-release.apk' 'D:\自动化任务\video2\mobile\release\卧龙AI-安卓版-<版本>.apk' -Force
Get-ChildItem 'D:\自动化任务\video2\mobile\release\卧龙AI-安卓版-<版本>.apk' | Select-Object Name, Length
```

## 6. 安装到真机（可选）

先复制到 ASCII 路径再安装（PowerShell 5 处理中文路径容易出问题）：

```powershell
$adb = 'E:/AIDev/android-sdk/platform-tools/adb.exe'
Copy-Item 'D:\自动化任务\video2\mobile\release\卧龙AI-安卓版-<版本>.apk' "$env:TEMP\wolong-<版本>.apk" -Force
& $adb install -r "$env:TEMP\wolong-<版本>.apk"
```

- `-r` 覆盖安装，保留供应商 Key、监控数据、已下载的离线语音包
- 核对版本：

```powershell
& $adb shell dumpsys package com.videoauto2.mobile | Select-String 'versionName|versionCode' | Select-Object -First 2
```

- 启动：

```powershell
& $adb shell am start -n com.videoauto2.mobile/.MainActivity
```

## 7. 真机调试（需要看 WebView 日志时）

正式包不可调试。需要调试时临时在 `mobile/android/app/build.gradle` 的 `release` 块加一行 `debuggable true` → 重新 `assembleRelease` → `adb install -r` 安装 → 连 CDP；**调试完必须删掉 `debuggable true` 并重新构建正式包**。

```powershell
$adb = 'E:/AIDev/android-sdk/platform-tools/adb.exe'
$appPid = (& $adb shell pidof com.videoauto2.mobile).Trim()
& $adb forward tcp:9222 localabstract:webview_devtools_remote_$appPid
(Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:9222/json/list').Content
```

- 变量名不要用 `$pid`（PowerShell 内置只读，会静默用成当前 PowerShell 进程 PID）
- WebView 调试用 Python `websocket-client` 直连页面 ws（`suppress_origin=True`）；Playwright `connect_over_cdp` 不适用
- 本地服务联调：`adb reverse tcp:8765 tcp:8765` + Python `http.server 8765 --bind 127.0.0.1`，用完 `adb reverse --remove tcp:8765`
- 调试完清理临时文件，别把调试包当正式包发出去

## 8. 发布

按 [构建与发布方法.md](./构建与发布方法.md) 第 11 节：

1. `mobile/scripts/make-update-manifest.mjs` 生成两份 `latest-android.yml`（Gitee / GitHub 各一份，URL 指向各自发行版附件）；
2. Gitee：创建发行版 `v<版本>-android`，上传 `VideoAuto2-Android-<版本>.apk`，**把发行版设为预发行（prerelease=true）**，清单写入 `.tools/gitee-video2/latest-android.yml` 并推送 master；
3. GitHub：API 创建发行版 `v<版本>-android`（`prerelease: true`，不本地 push 标签），上传 APK 与 `latest-android.yml`；该标签不会触发 Windows 构建；
4. 电脑版发行版必须成为两端仓库的 `releases/latest`，并给它补传当前 `latest-android.yml`（安卓 GitHub 更新源读取它）；
5. 验证双源 `latest-android.yml` 返回新版本、APK 链接 200；Gitee 附件总量 1G，安卓版也保留最近 2 个发行版，更旧的删除。

## 9. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `cmd /c` 被拦截 | 安全策略禁止 | 用 `& .\gradlew.bat assembleRelease` |
| Kotlin / Java 编译目标不一致 | javac 21 与 kotlin 17 不一致 | 确认 `app/build.gradle` 有 `kotlinOptions { jvmTarget = '21' }` |
| `adb install` 中文路径失败 | PowerShell 5 路径编码 | 先复制到 `$env:TEMP` 的 ASCII 路径再装 |
| APK 只有约 6MB | 缺 `sherpa-onnx-2.0.4.aar` 或 `abiFilters` 被改 | 正常含离线语音运行时约 43MB，检查 `app/libs/` 与 `ndk { abiFilters 'arm64-v8a' }` |
| APK 超过 100MB | 误打入其他 CPU 架构 | 检查 `ndk { abiFilters 'arm64-v8a' }` |
| 安装后界面没变化 | 没重新构建前端或没同步 | 重跑 `npm run build` + `npx cap sync android` 再编译 |
| 更新检查一直失败 / 版本不对 | 版本号 4 处没同步，或没发新清单 | 核对第 1 节 4 处版本号；发布后验证双源 `latest-android.yml` |
| PowerShell 脚本中文乱码 | 临时脚本中文路径/编码 | 临时文件放 ASCII 路径，读文件加 `-Encoding UTF8` |
| `git credential fill` 报错 | `$ErrorActionPreference='Stop'` 把 stderr 当终止错误 | 去掉该设置再取凭据 |
| 手机上没弹通知但任务在跑 | Android 13+ 未授予通知权限 | 前台服务仍生效，可在系统设置里给卧龙AI 开启通知 |
