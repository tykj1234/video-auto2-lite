import test from 'node:test'
import assert from 'node:assert/strict'

import { durationOptionsFor, nearestDuration } from './modelDuration.ts'

const model = {
  value: 'yx-wan-3.0',
  label: 'yx-wan-3.0',
  durations: Array.from({ length: 17 }, (_, index) => index + 4),
  duration_by_resolution: {
    '480p': Array.from({ length: 17 }, (_, index) => index + 4),
    '720p': Array.from({ length: 7 }, (_, index) => index + 4),
  },
}

test('duration options follow the selected resolution', () => {
  assert.deepEqual(durationOptionsFor(model, [5, 10], '720p'), [4, 5, 6, 7, 8, 9, 10])
  assert.equal(durationOptionsFor(model, [5, 10], '480p').at(-1), 20)
})

test('models without resolution-specific durations keep the existing list', () => {
  const fallback = [5, 10, 15]
  assert.deepEqual(durationOptionsFor({ value: 'other', label: 'other' }, fallback, '720p'), fallback)
})

test('invalid duration snaps to the nearest supported value', () => {
  const options = durationOptionsFor(model, [5, 10], '720p')
  assert.equal(nearestDuration(options, 15), 10)
  assert.equal(nearestDuration(options, 3), 4)
  assert.equal(nearestDuration(options, 8), 8)
})
