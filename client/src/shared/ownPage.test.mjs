import test from 'node:test'
import assert from 'node:assert/strict'

import { isOwnPageUrl } from './ownPage.ts'

const DEV_HOME = 'http://localhost:5173/'
const PACKED_HOME = 'file:///C:/Apps/Wolong/resources/app.asar/renderer/index.html'

test('dev: only the dev server origin counts as own page', () => {
  assert.equal(isOwnPageUrl('http://localhost:5173/', DEV_HOME), true)
  assert.equal(isOwnPageUrl('http://localhost:5173/index.html?x=1#/peer', DEV_HOME), true)
  assert.equal(isOwnPageUrl('https://example.com/', DEV_HOME), false)
  assert.equal(isOwnPageUrl('http://localhost:5174/', DEV_HOME), false)
  assert.equal(isOwnPageUrl('http://localhost:5173.evil.example/', DEV_HOME), false)
  assert.equal(isOwnPageUrl('file:///C:/Windows/win.ini', DEV_HOME), false)
  assert.equal(isOwnPageUrl('javascript:alert(1)', DEV_HOME), false)
})

test('packaged: only files in the bundled renderer directory count', () => {
  assert.equal(isOwnPageUrl(PACKED_HOME, PACKED_HOME), true)
  assert.equal(
    isOwnPageUrl('file:///C:/Apps/Wolong/resources/app.asar/renderer/assets/index.js', PACKED_HOME),
    true,
  )
  assert.equal(
    isOwnPageUrl('file:///C:/Apps/Wolong/resources/app.asar/renderer-evil/index.html', PACKED_HOME),
    false,
  )
  assert.equal(isOwnPageUrl('file:///C:/Windows/win.ini', PACKED_HOME), false)
  assert.equal(isOwnPageUrl('http://localhost:5173/', PACKED_HOME), false)
})

test('malformed input is rejected', () => {
  assert.equal(isOwnPageUrl('', DEV_HOME), false)
  assert.equal(isOwnPageUrl('not a url', DEV_HOME), false)
  assert.equal(isOwnPageUrl(undefined, DEV_HOME), false)
  assert.equal(isOwnPageUrl('http://localhost:5173/', ''), false)
})
