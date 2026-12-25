import test from 'node:test'
import assert from 'node:assert/strict'

import {
  pickRefVideoModel,
  refVideoIssue,
  refVideoLimitForModel,
  REF_VIDEO_MAX_BYTES,
} from './refVideo.ts'

test('refVideoLimitForModel only gives Seedance 2.5 the 30s limit', () => {
  assert.equal(refVideoLimitForModel('seedance-2-5-jy'), 30)
  assert.equal(refVideoLimitForModel('doubao-seedance-2.5-pro'), 30)
  assert.equal(refVideoLimitForModel('seedance-2.0'), 15)
  assert.equal(refVideoLimitForModel('kling-2.6'), 15)
})

test('refVideoIssue checks size, pixels and duration', () => {
  assert.equal(refVideoIssue(null), '')
  assert.equal(refVideoIssue({ size: 10 * 1024 * 1024, durationSec: 12, width: 720, height: 1280 }), '')
  assert.match(refVideoIssue({ size: REF_VIDEO_MAX_BYTES + 1 }), /50MB/)
  assert.match(refVideoIssue({ size: 1024, width: 320, height: 480, durationSec: 10 }), /480P/)
  assert.match(refVideoIssue({ size: 1024, width: 720, height: 1280, durationSec: 31 }), /30 秒/)
  // 15–30 秒之间不算超限，由模型上限决定。
  assert.equal(refVideoIssue({ size: 1024, width: 720, height: 1280, durationSec: 22 }), '')
})

test('pickRefVideoModel prefers current model and respects 30s limit', () => {
  const models = [
    { value: 'kling', ref_video_cap: 0 },
    { value: 'wan', ref_video_cap: 2 },
    { value: 'seedance-2-5-jy', ref_video_cap: 3 },
  ]
  assert.equal(pickRefVideoModel(models, 'kling', 10)?.value, 'wan')
  assert.equal(pickRefVideoModel(models, 'wan', 10)?.value, 'wan')
  // 超过 15 秒只能选 30 秒上限的模型。
  assert.equal(pickRefVideoModel(models, 'wan', 22)?.value, 'seedance-2-5-jy')
  assert.equal(pickRefVideoModel([models[0], models[1]], '', 22), null)
  assert.equal(pickRefVideoModel([], '', 10), null)
})
