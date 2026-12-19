const test = require('node:test')
const assert = require('node:assert/strict')
const { validateTargets, aggregate, actionPackage, processPackage } = require('../src/server')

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
  assert.equal(aggregate(submission, [{ submissionId: 's', status: 'ready_for_review' }, { submissionId: 's', status: 'new' }]), 'ready_for_review')
  assert.equal(aggregate(submission, [{ submissionId: 's', status: 'ready_for_review' }, { submissionId: 's', status: 'discarded' }]), 'ready_for_review')
  assert.equal(aggregate(submission, [{ submissionId: 's', status: 'discarded' }, { submissionId: 's', status: 'discarded' }]), 'discarded')
})

test('new package can be discarded before processing', () => {
  const store = { events: [] }
  const pkg = { id: 'p', status: 'new', reviewStatus: 'new' }
  assert.equal(actionPackage(store, pkg, 'discard', ''), '')
  assert.equal(pkg.status, 'discarded')
})

test('processing without a source fails with an explicit reason', async () => {
  const store = { events: [] }
  const submission = { id: 's', sourceUrl: '' }
  const pkg = { id: 'p', submissionId: 's', accountId: 'a', status: 'queued', reviewStatus: 'queued' }
  await processPackage(store, submission, pkg)
  assert.equal(pkg.status, 'failed')
  assert.match(pkg.error.message, /SOURCE_URL_REQUIRED/)
})
