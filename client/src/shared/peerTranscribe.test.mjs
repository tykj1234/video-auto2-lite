import test from 'node:test'
import assert from 'node:assert/strict'

import {
  LOCAL_UNSUPPORTED_TEXT,
  appendWorkDesc,
  formatBytes,
  localErrorHint,
  localProgressText,
  localResultSummary,
} from './peerTranscribe.ts'

test('formats byte sizes', () => {
  assert.equal(formatBytes(239233841), '228.2 MB')
  assert.equal(formatBytes(1536), '2 KB')
  assert.equal(formatBytes(0), '0 MB')
  assert.equal(formatBytes('bad'), '0 MB')
})

test('turns progress events into text', () => {
  assert.equal(localProgressText({ stage: 'resolving' }), '正在解析视频地址…')
  assert.ok(localProgressText({ stage: 'download', percent: 50, file: 'tokens.txt', received: 5, total: 10 }).includes('词表 50%'))
  const modelDownload = localProgressText({ stage: 'download', percent: 30, file: 'model.onnx', received: 1024, total: 2048 })
  assert.ok(modelDownload.includes('模型 30%'))
  assert.ok(modelDownload.includes('1 KB / 2 KB'))
  const videoDownload = localProgressText({ stage: 'downloading', percent: 40, received: 1024 })
  assert.equal(videoDownload, '正在本机下载视频 40%（1 KB）')
  assert.ok(
    localProgressText({ stage: 'downloading', percent: 40, received: 1024, total: 2048 }).includes('1 KB / 2 KB'),
  )
  assert.equal(localProgressText({ stage: 'extracting', percent: 55 }), '正在抽取音频 55%')
  assert.equal(
    localProgressText({ stage: 'transcribing', percent: 40, chunk: 2, chunks: 5 }),
    '正在本机转写第 2/5 段（40%）',
  )
  assert.equal(localProgressText({ stage: 'transcribing' }), '正在加载本机语音模型…')
  assert.equal(localProgressText({ stage: 'done' }), '完成')
  assert.equal(localProgressText({ stage: 'something-new' }), '处理中…')
})

test('summarizes a finished transcription', () => {
  const text = localResultSummary({ text: '一二三', elapsed_ms: 2500 })
  assert.ok(text.includes('3 字'))
  assert.ok(text.includes('2.5 秒'))
})

test('never overwrites text the user already wrote', () => {
  assert.deepEqual(appendWorkDesc('', '新文案'), { text: '新文案', action: 'replace' })
  assert.deepEqual(appendWorkDesc('已有文案', '新文案'), { text: '已有文案\n新文案', action: 'append' })
  assert.deepEqual(appendWorkDesc('已有文案 新文案', '新文案'), { text: '已有文案 新文案', action: 'skip' })
  assert.deepEqual(appendWorkDesc('已有文案', '  '), { text: '已有文案', action: 'empty' })
})

test('maps failures to guidance and explains the desktop limitation', () => {
  assert.equal(localErrorHint(LOCAL_UNSUPPORTED_TEXT), LOCAL_UNSUPPORTED_TEXT)
  assert.ok(localErrorHint('模型未安装').includes('离线语音包'))
  assert.ok(localErrorHint('没有识别到口播').includes('手动粘贴文案'))
  assert.equal(localErrorHint('已取消'), '已取消本次本机转写。')
  assert.ok(localErrorHint('作品已删除').includes('仅自己可见'))
  assert.ok(localErrorHint('解析视频地址失败').includes('抖音可能更新了页面'))
  assert.ok(localErrorHint('下载视频失败：超时').includes('抖音可能更新了页面'))
  assert.equal(localErrorHint(''), '本机转写失败，请稍后重试')
  assert.equal(localErrorHint('自定义错误'), '自定义错误')
})
