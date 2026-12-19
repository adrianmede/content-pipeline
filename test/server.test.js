const test = require('node:test')
const assert = require('node:assert/strict')
const { validateTargets, aggregate } = require('../src/server')

test('targets require an active account with matching platform and no duplicates', () => {
  const accounts = [{ id: 'a', platform: 'douyin', status: 'active' }]
  assert.equal(validateTargets([{ accountId: 'a', platform: 'douyin' }], accounts), '')
  assert.match(validateTargets([{ accountId: 'a', platform: 'youtube' }], accounts), /平台不匹配/)
  assert.match(validateTargets([{ accountId: 'a', platform: 'douyin' }, { accountId: 'a', platform: 'douyin' }], accounts), /不能重复/)
})
test('submission aggregate follows package states', () => {
  const submission = { id: 's' }
  assert.equal(aggregate(submission, [{ submissionId: 's', status: 'queued' }]), 'queued')
  assert.equal(aggregate(submission, [{ submissionId: 's', status: 'ready_for_review' }]), 'ready_for_review')
  assert.equal(aggregate(submission, [{ submissionId: 's', status: 'published' }, { submissionId: 's', status: 'published' }]), 'published')
})
