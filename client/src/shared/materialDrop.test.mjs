import test from 'node:test'
import assert from 'node:assert/strict'

import { classifyMaterialPath, planMaterialDrop } from './materialDrop.ts'

test('classifies supported image, video and audio extensions regardless of case', () => {
  assert.equal(classifyMaterialPath('C:\\assets\\参考图.PNG'), 'image')
  assert.equal(classifyMaterialPath('C:\\assets\\clip.MOV'), 'video')
  assert.equal(classifyMaterialPath('C:\\assets\\song.MP3'), 'audio')
  assert.equal(classifyMaterialPath('C:\\assets\\voice.wav'), 'audio')
  assert.equal(classifyMaterialPath('C:\\assets\\notes.txt'), null)
})

test('plans mixed drops by material kind and keeps valid files', () => {
  const result = planMaterialDrop([
    'C:\\assets\\a.png',
    'C:\\assets\\b.mp4',
    'C:\\assets\\c.wav',
    'C:\\assets\\readme.pdf',
  ], {
    image: { existing: 0, cap: 9 },
    video: { existing: 0, cap: 5 },
    audio: { existing: 0, cap: 3 },
  })
  assert.deepEqual(result.accepted, {
    image: ['C:\\assets\\a.png'],
    video: ['C:\\assets\\b.mp4'],
    audio: ['C:\\assets\\c.wav'],
  })
  assert.deepEqual(result.rejected, ['readme.pdf：不支持的素材格式'])
})

test('rejects unsupported material types without uploading them', () => {
  const result = planMaterialDrop(['C:\\assets\\a.mp4', 'C:\\assets\\b.mp3'], {
    image: { existing: 0, cap: 9 },
    video: { existing: 0, cap: 0 },
    audio: { existing: 1, cap: 1 },
  })
  assert.deepEqual(result.accepted, { image: [], video: [], audio: [] })
  assert.deepEqual(result.rejected, [
    'a.mp4：当前模型不支持参考视频',
    'b.mp3：参考音频最多 1 段，已达上限',
  ])
})

test('rejects files beyond remaining capacity instead of silently truncating', () => {
  const result = planMaterialDrop([
    'C:\\assets\\1.png',
    'C:\\assets\\2.png',
    'C:\\assets\\3.png',
  ], {
    image: { existing: 8, cap: 9 },
    video: { existing: 0, cap: 5 },
    audio: { existing: 0, cap: 3 },
  })
  assert.deepEqual(result.accepted.image, ['C:\\assets\\1.png'])
  assert.deepEqual(result.rejected, [
    '2.png：参考图最多 9 张，已达上限',
    '3.png：参考图最多 9 张，已达上限',
  ])
})
