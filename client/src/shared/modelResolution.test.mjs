import test from 'node:test'
import assert from 'node:assert/strict'

import {
  aliasResolution,
  mergeResolutions,
  normalizeResolution,
  resolutionTwin,
  sortResolutions,
} from './modelResolution.ts'

test('resolution twins map both ways and ignore case', () => {
  assert.equal(resolutionTwin('720p'), '768p')
  assert.equal(resolutionTwin('768P'), '720p')
  assert.equal(resolutionTwin('1080p'), '1088p')
  assert.equal(resolutionTwin('4k'), '2160p')
  assert.equal(resolutionTwin('2160p'), '4k')
  assert.equal(resolutionTwin('1440p'), '2k')
})

test('resolution twins return empty for tiers without an alias', () => {
  assert.equal(resolutionTwin('480p'), '')
  assert.equal(resolutionTwin(''), '')
  assert.equal(resolutionTwin(undefined), '')
})

test('normalizeResolution trims, lowercases and tolerates empty input', () => {
  assert.equal(normalizeResolution(' 720P '), '720p')
  assert.equal(normalizeResolution(''), '')
  assert.equal(normalizeResolution(null), '')
})

test('sortResolutions orders tiers from low to high and keeps unknown tiers last', () => {
  assert.deepEqual(sortResolutions(['1080p', '480p', '720p', '4k']), ['480p', '720p', '1080p', '4k'])
  assert.deepEqual(sortResolutions(['zzz', '720p', 'aaa']), ['720p', 'aaa', 'zzz'])
  assert.deepEqual(sortResolutions([]), [])
})

test('sortResolutions does not mutate the input array', () => {
  const input = ['1080p', '480p']
  sortResolutions(input)
  assert.deepEqual(input, ['1080p', '480p'])
})

test('mergeResolutions keeps pricing tiers and skips same-tier aliases from capabilities', () => {
  // 720p is the display alias of 768p, 1088p the alias of 1080p: neither is added twice.
  assert.deepEqual(mergeResolutions(['768p', '1080p'], ['720p', '480p', '1088p']), ['480p', '768p', '1080p'])
})

test('mergeResolutions drops duplicates and empty values', () => {
  assert.deepEqual(mergeResolutions(['720p', '720p', ''], ['720p']), ['720p'])
  assert.deepEqual(mergeResolutions([], ['', '1080p']), ['1080p'])
  assert.deepEqual(mergeResolutions([], []), [])
})

test('mergeResolutions falls back to capabilities when pricing has fewer tiers', () => {
  assert.deepEqual(mergeResolutions(['1080p'], ['720p']), ['720p', '1080p'])
})

test('aliasResolution keeps the current tier when it is still offered', () => {
  assert.equal(aliasResolution('720p', ['720p', '1080p']), '720p')
  assert.equal(aliasResolution('1080P', ['480p', '1080p']), '1080p')
})

test('aliasResolution maps an old draft to the same-tier alias', () => {
  assert.equal(aliasResolution('720p', ['480p', '768p']), '768p')
  assert.equal(aliasResolution('2k', ['1080p', '1440p']), '1440p')
})

test('aliasResolution returns empty when neither the tier nor its alias is offered', () => {
  assert.equal(aliasResolution('1080p', ['480p']), '')
  assert.equal(aliasResolution('1088p', ['480p']), '')
  assert.equal(aliasResolution('', ['480p']), '')
})
