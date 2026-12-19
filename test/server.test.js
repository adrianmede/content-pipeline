const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { validateTargets, aggregate, actionPackage, processPackage, builtinTranscript, builtinRewrite, createZipArchive } = require('../src/server')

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

test('built-in providers generate copy fields and a zip archive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-pipeline-'))
  const video = path.join(dir, 'video.mp4'); const transcript = path.join(dir, 'transcript.json'); const copy = path.join(dir, 'copy.json'); const text = path.join(dir, 'copy.txt'); const zip = path.join(dir, 'package.zip')
  fs.writeFileSync(video, 'video')
  builtinTranscript(video, transcript)
  const result = builtinRewrite(transcript, { positioning: '测试定位', titlePatterns: ['测试标题'], goodTopics: ['测试标签'] }, copy)
  fs.writeFileSync(text, `标题：${result.title}\n正文：${result.body}\n标签：${result.tags.join('、')}`)
  createZipArchive(zip, [{ name: 'video.mp4', path: video }, { name: 'copy.txt', path: text }])
  assert.equal(result.provider, 'builtin-local')
  assert.equal(fs.existsSync(zip), true)
  assert.ok(fs.statSync(zip).size > 30)
  fs.rmSync(dir, { recursive: true, force: true })
})
