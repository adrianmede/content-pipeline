const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
// processPackage writes to the configured store even when input validation fails.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-suite-'))
process.env.DOTENV_FILE = path.join(sandbox, '.env')
process.env.DATA_FILE = path.join(sandbox, 'store.json')
process.env.PROCESSING_DIR = path.join(sandbox, 'processing')
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }))
const { validateTargets, aggregate, actionPackage, processPackage, zhipuTranscript, zhipuRewrite, createZipArchive } = require('../src/server')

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

test('mock Zhipu providers pass transcript text into rewrite and generate a zip archive', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-pipeline-'))
  const video = path.join(dir, 'video.mp4'); const transcript = path.join(dir, 'transcript.json'); const copy = path.join(dir, 'copy.json'); const text = path.join(dir, 'copy.txt'); const zip = path.join(dir, 'package.zip')
  fs.writeFileSync(video, 'video')
  const previousKey = process.env.ZHIPU_API_KEY
  const previousFetch = global.fetch
  process.env.ZHIPU_API_KEY = 'mock-key'
  global.fetch = async (url, options) => {
    if (String(url).endsWith('/audio/transcriptions')) return { ok: true, status: 200, text: async () => JSON.stringify({ text: '这是来自音频的真实转写内容' }) }
    const request = JSON.parse(options.body)
    assert.match(request.messages[1].content, /这是来自音频的真实转写内容/)
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: '测试标题', body: '根据这是来自音频的真实转写内容改写', tags: ['测试标签'] }) } }] }) }
  }
  try {
    await zhipuTranscript(video, transcript)
    const result = await zhipuRewrite(transcript, { positioning: '测试定位', titlePatterns: ['测试标题'], goodTopics: ['测试标签'] }, copy)
    fs.writeFileSync(text, `标题：${result.title}\n正文：${result.body}\n标签：${result.tags.join('、')}\n\n审核提示：发布前必须人工审核。`)
    createZipArchive(zip, [{ name: 'video.mp4', path: video }, { name: 'copy.txt', path: text }])
    assert.equal(result.provider, 'zhipu')
    assert.match(result.body, /这是来自音频的真实转写内容/)
    assert.equal(fs.existsSync(zip), true)
    assert.ok(fs.statSync(zip).size > 30)
  } finally {
    if (previousKey === undefined) delete process.env.ZHIPU_API_KEY
    else process.env.ZHIPU_API_KEY = previousKey
    global.fetch = previousFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Zhipu provider fails clearly when the local key is missing', async () => {
  const previousKey = process.env.ZHIPU_API_KEY
  delete process.env.ZHIPU_API_KEY
  try { await assert.rejects(() => zhipuTranscript('missing-video.mp4', 'missing-transcript.json'), /ZHIPU_API_KEY_REQUIRED/) }
  finally { if (previousKey !== undefined) process.env.ZHIPU_API_KEY = previousKey }
})

test('Zhipu transcription retries transient 5xx and uses the corrected ASR model', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-pipeline-retry-'))
  const audio = path.join(dir, 'chunk-000.wav'); const output = path.join(dir, 'transcript.json')
  fs.writeFileSync(audio, 'audio')
  const previousKey = process.env.ZHIPU_API_KEY
  const previousModel = process.env.ZHIPU_TRANSCRIPT_MODEL
  const previousFetch = global.fetch
  delete process.env.ZHIPU_TRANSCRIPT_MODEL
  process.env.ZHIPU_API_KEY = 'mock-key'
  let calls = 0
  global.fetch = async (_url, options) => {
    calls += 1
    assert.equal(await options.body.get('model'), 'glm-asr-2512')
    if (calls === 1) return { ok: false, status: 503, text: async () => '{}' , arrayBuffer: async () => new ArrayBuffer(0) }
    assert.equal(options.body.get('file').name, calls === 2 ? 'chunk-000.wav' : 'chunk-001.wav')
    return { ok: true, status: 200, text: async () => JSON.stringify({ text: calls === 2 ? '重试后转写成功' : '第二片' }) }
  }
  try {
    const { zhipuTranscript } = require('../src/server')
    const second = path.join(dir, 'chunk-001.wav')
    fs.writeFileSync(second, 'second')
    const result = await zhipuTranscript([audio, second], output)
    assert.equal(calls, 3)
    assert.equal(result.chunks, 2)
    assert.equal(result.text, '重试后转写成功\n第二片')
  } finally {
    if (previousKey === undefined) delete process.env.ZHIPU_API_KEY
    else process.env.ZHIPU_API_KEY = previousKey
    if (previousModel === undefined) delete process.env.ZHIPU_TRANSCRIPT_MODEL
    else process.env.ZHIPU_TRANSCRIPT_MODEL = previousModel
    global.fetch = previousFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing key leaves the entire package failed, without a placeholder', async () => {
  const previous = process.env
  process.env = { ...previous, ZHIPU_API_KEY: '', TRANSCRIPT_PROVIDER_COMMAND: '', REWRITE_PROVIDER_COMMAND: '' }
  try {
    const pkg = { id: 'nokey', accountId: 'acct' }
    const store = { accounts: [{ id: 'acct' }], packages: [pkg], events: [] }
    await processPackage(store, { id: 's', sourceUrl: 'https://example.invalid/post' }, pkg)
    assert.equal(pkg.status, 'failed')
    assert.match(pkg.error.message, /ZHIPU_API_KEY_REQUIRED/)
    assert.equal(pkg.archivePath, undefined)
    assert.equal(store.events.at(-1).action, 'processing_failed')
  } finally {
    process.env = previous
  }
})
