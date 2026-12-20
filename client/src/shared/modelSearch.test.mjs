import test from 'node:test'
import assert from 'node:assert/strict'

import { expandQuery, matchModelQuery, normalizeModelText } from './modelSearch.ts'

const seedance = { value: 'doubao-seedance-2-5', label: '即梦 2.5', tags: ['文生视频'] }
const kling = { value: 'kling-4.0', label: 'Kling 4.0' }

test('normalizeModelText lowercases and strips separators', () => {
  assert.equal(normalizeModelText('SD 2.5-pro'), 'sd25pro')
  assert.equal(normalizeModelText('即梦 2.5（专业）'), '即梦25专业')
  assert.equal(normalizeModelText('a_b.c/d\\e'), 'abcde')
  assert.equal(normalizeModelText(''), '')
  assert.equal(normalizeModelText(null), '')
})

test('expandQuery expands a family alias into the canonical name', () => {
  assert.deepEqual(expandQuery('sd2.5'), ['sd25', 'seedance25'])
  assert.deepEqual(expandQuery('可灵'), ['可灵', 'kling'])
  assert.deepEqual(expandQuery('海螺'), ['海螺', 'minimax'])
})

test('expandQuery keeps unknown queries as-is and drops empty ones', () => {
  assert.deepEqual(expandQuery('xyz'), ['xyz'])
  assert.deepEqual(expandQuery(''), [])
  assert.deepEqual(expandQuery('   '), [])
})

test('empty query matches every model', () => {
  assert.equal(matchModelQuery(seedance, ''), true)
  assert.equal(matchModelQuery(kling, ''), true)
})

test('aliases match the real model name', () => {
  assert.equal(matchModelQuery(seedance, 'sd2.5'), true)
  assert.equal(matchModelQuery(seedance, 'SD 2.5'), true)
  assert.equal(matchModelQuery(seedance, '即梦 2.5'), true)
  assert.equal(matchModelQuery(seedance, 'dreamina'), true)
})

test('a Chinese alias matches a model that only carries the English family name', () => {
  assert.equal(matchModelQuery(kling, '可灵'), true)
  assert.equal(matchModelQuery(kling, 'kl4.0'), true)
  assert.equal(matchModelQuery({ value: 'm-minimax-h3-fnosub', label: 'MiniMax H3' }, '海螺'), true)
})

test('official model names and tags are searchable', () => {
  assert.equal(matchModelQuery({ value: 'x', label: 'X', official_model: 'wan-2.5' }, 'wan2.5'), true)
  assert.equal(matchModelQuery(seedance, '文生视频'), true)
})

test('a query does not match models from another family', () => {
  assert.equal(matchModelQuery(seedance, '可灵'), false)
  assert.equal(matchModelQuery(kling, 'sd'), false)
  assert.equal(matchModelQuery(seedance, 'kling'), false)
})
