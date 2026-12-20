import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRedeemCode, redeemAmount, redeemErrorMessage } from './redeem.ts'

test('兑换码去掉空格和换行', () => {
  assert.equal(normalizeRedeemCode('  RC-abc 123\n'), 'RC-abc123')
  assert.equal(normalizeRedeemCode(''), '')
  assert.equal(normalizeRedeemCode(undefined), '')
})

test('到账金额优先取元，其次由分换算', () => {
  assert.equal(redeemAmount({ amount: 10, amount_cents: 1000 }), 10)
  assert.equal(redeemAmount({ amount_cents: 1050 }), 10.5)
  assert.equal(redeemAmount({}), null)
  assert.equal(redeemAmount(null), null)
})

test('错误文案按错误码统一，未知码回退接口原文', () => {
  assert.equal(redeemErrorMessage('invalid_code', 'raw'), '兑换码无效、已使用或已过期，请检查后重试')
  assert.equal(redeemErrorMessage('rate_limit_exceeded'), '操作过于频繁，请稍后再试')
  assert.equal(redeemErrorMessage('redeem_timeout'), '请求超时，请先刷新余额确认是否到账，避免重复提交')
  assert.equal(redeemErrorMessage('something_new', '接口原话'), '接口原话')
  assert.equal(redeemErrorMessage('', ''), '充值失败，请稍后重试')
})
