import test from 'node:test'
import assert from 'node:assert/strict'

import { isEmptyDraft, parseDraft, serializeDraft } from './draft.ts'

const sample = {
  model: 'yx-seedance2.5-flash-jm',
  prompt: '院门对峙与看表反制 @图片1',
  duration: 5,
  aspectRatio: '9:16',
  resolution: '720p',
  references: [{ reference_id: 'ref_1', filename: 'a.png', preview: 'data:image/png;base64,AA' }],
  videos: [],
  audios: [{ reference_id: 'refa_1', filename: 'b.wav' }],
}

test('restores a saved draft including prompt and materials', () => {
  const draft = parseDraft(JSON.stringify(sample))
  assert.ok(draft)
  assert.equal(draft.prompt, sample.prompt)
  assert.equal(draft.model, sample.model)
  assert.equal(draft.duration, 5)
  assert.equal(draft.references.length, 1)
  assert.equal(draft.references[0].reference_id, 'ref_1')
  assert.equal(draft.audios[0].filename, 'b.wav')
})

test('returns null for empty or corrupted draft payloads', () => {
  assert.equal(parseDraft(null), null)
  assert.equal(parseDraft(''), null)
  assert.equal(parseDraft('{not json'), null)
  assert.equal(parseDraft('null'), null)
})

test('drops malformed materials but keeps the prompt', () => {
  const draft = parseDraft(JSON.stringify({
    prompt: '只有提示词',
    references: [{ filename: 'no-id.png' }, null, { reference_id: 'ref_2', filename: 'b.png' }],
  }))
  assert.ok(draft)
  assert.equal(draft.prompt, '只有提示词')
  assert.deepEqual(draft.references.map((item) => item.reference_id), ['ref_2'])
})

test('treats an empty form as no draft so storage can be cleared', () => {
  const empty = parseDraft(JSON.stringify({
    model: '', prompt: '', references: [], videos: [], audios: [],
  }))
  assert.ok(empty)
  assert.equal(isEmptyDraft(empty), true)
  assert.equal(serializeDraft(empty), null)
  assert.equal(isEmptyDraft(parseDraft(JSON.stringify(sample))), false)
})
