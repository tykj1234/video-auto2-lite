import test from 'node:test'
import assert from 'node:assert/strict'

import { isAllowedDouyinUrl } from './peerLink.ts'

test('allows douyin share hosts and their subdomains', () => {
  assert.equal(isAllowedDouyinUrl('https://v.douyin.com/iABCdef/'), true)
  assert.equal(isAllowedDouyinUrl('http://www.iesdouyin.com/share/video/1'), true)
  assert.equal(isAllowedDouyinUrl('https://www.douyin.com/video/1234567890'), true)
  assert.equal(isAllowedDouyinUrl('https://douyin.com'), true)
})

test('rejects look-alike hosts, other schemes and malformed input', () => {
  assert.equal(isAllowedDouyinUrl('https://v.douyin.com.evil.example/x'), false)
  assert.equal(isAllowedDouyinUrl('https://notdouyin.com/x'), false)
  assert.equal(isAllowedDouyinUrl('https://example.com/?u=https://v.douyin.com/x'), false)
  assert.equal(isAllowedDouyinUrl('file:///C:/Windows'), false)
  assert.equal(isAllowedDouyinUrl('javascript:alert(1)'), false)
  assert.equal(isAllowedDouyinUrl(''), false)
  assert.equal(isAllowedDouyinUrl(undefined), false)
  assert.equal(isAllowedDouyinUrl('v.douyin.com/abc'), false)
})
