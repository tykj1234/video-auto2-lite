// 生成安卓自动更新清单 latest-android.yml（与桌面端 latest.yml 同思路）。
// 用法：
//   node mobile/scripts/make-update-manifest.mjs <apk路径> <版本号> <APK完整下载地址> [更新说明] [输出文件]
// 示例：
//   node mobile/scripts/make-update-manifest.mjs mobile/release/卧龙AI-安卓版-0.1.70.apk 0.1.70 \
//     https://gitee.com/xuanju-residence/video2/releases/download/v0.1.70-android/VideoAuto2-Android-0.1.70.apk \
//     "修复若干问题" mobile/release/latest-android.yml
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'

const [apkPath, version, downloadUrl, notes = '', outPath = ''] = process.argv.slice(2)
if (!apkPath || !version || !downloadUrl) {
  console.error('用法: node make-update-manifest.mjs <apk> <version> <downloadUrl> [notes] [outFile]')
  process.exit(1)
}

const bytes = readFileSync(apkPath)
const sha512 = createHash('sha512').update(bytes).digest('base64')
const size = statSync(apkPath).size
const releaseDate = new Date().toISOString()
const noteLines = String(notes || '')
  .split(/\r?\n/)
  .filter((line) => line.trim())
  .map((line) => `  ${line.trim()}`)

const yml = [
  `version: ${version}`,
  'files:',
  `  - url: ${downloadUrl}`,
  `    sha512: ${sha512}`,
  `    size: ${size}`,
  `path: ${downloadUrl}`,
  `sha512: ${sha512}`,
  `releaseDate: '${releaseDate}'`,
  ...(noteLines.length ? ['releaseNotes: |', ...noteLines] : []),
  '',
].join('\n')

if (outPath) {
  writeFileSync(outPath, yml, 'utf8')
  console.log(`已写入 ${outPath}（version=${version} size=${size}）`)
} else {
  process.stdout.write(yml)
}
