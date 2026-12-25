import test from 'node:test'
import assert from 'node:assert/strict'

import { accountStateOf, activeProviderOf } from './account.ts'

test('accountStateOf tells unlogged, default and custom providers apart', () => {
  assert.equal(accountStateOf(null), 'unlogged')
  assert.equal(accountStateOf(undefined), 'unlogged')
  assert.equal(accountStateOf({ has_api_key: false, default_relay: true }), 'unlogged')
  assert.equal(accountStateOf({ has_api_key: false, default_relay: false }), 'unlogged')
  assert.equal(accountStateOf({ has_api_key: true, default_relay: true }), 'default')
  assert.equal(accountStateOf({ has_api_key: true, default_relay: false }), 'custom')
  // default_relay 缺省时按自定义供应商处理，不能误显示余额和充值。
  assert.equal(accountStateOf({ has_api_key: true }), 'custom')
})

test('activeProviderOf picks the active provider only', () => {
  const active = { id: 'p2', active: true, has_api_key: true, default_relay: true }
  const idle = { id: 'p1', active: false, has_api_key: true, default_relay: true }
  assert.equal(activeProviderOf([idle, active]), active)
  assert.equal(activeProviderOf([idle]), null)
  assert.equal(activeProviderOf([]), null)
  assert.equal(activeProviderOf(null), null)
})
