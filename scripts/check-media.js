const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

const host = '127.0.0.1'
const lines = ['第一段开始。', '第二段结束。']
const copy = { title: '音频分片预验', body: '先提取音频，再检查合并顺序。', tags: ['音频'] }

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve))
  return 'http://' + host + ':' + server.address().port
}

function fixture(video, calls) {
  // Serve only our generated MP4 and a mock API. No third-party media or credentials.
  return http.createServer(async (req, res) => {
    try {
      if (req.url === '/sample.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': video.length })
        return res.end(video)
      }
      assert.equal(req.headers.authorization, 'Bearer media-check-only')
      const data = []
      for await (const part of req) data.push(part)
      const body = new Response(Buffer.concat(data), { headers: { 'Content-Type': req.headers['content-type'] } })
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/audio/transcriptions') {
        const form = await body.formData()
        assert.equal(form.get('model'), 'glm-asr-2512')
        const file = form.get('file')
        const audio = Buffer.from(await file.arrayBuffer())
        assert.equal(audio.toString('ascii', 0, 4), 'RIFF')
        assert.equal(audio.toString('ascii', 8, 12), 'WAVE')
        assert.equal(audio.readUInt16LE(22), 1)
        assert.equal(audio.readUInt32LE(24), 16000)
        const sampleBytes = audio.readUInt32LE(audio.indexOf('data') + 4)
        const seconds = sampleBytes / 32000
        const first = file.name === 'chunk-000000.wav'
        assert.ok(Math.abs(seconds - (first ? 25 : 15)) < 0.2)
        calls.push(file.name)
        if (calls.length === 1) return res.writeHead(503).end('{}')
        return res.end(JSON.stringify({ text: lines[first ? 0 : 1] }))
      }
      assert.equal(req.url, '/chat/completions')
      const request = await body.json()
      const prompt = request.messages.at(-1).content
      assert.ok(prompt.includes(lines.join('\n')))
      assert.ok(prompt.includes('音频制作'))
      calls.push('rewrite')
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(copy) } }] }))
    } catch (error) {
      calls.error = error
      res.writeHead(400).end('{}')
    }
  })
}

// The service stores uncompressed ZIP entries. Check each downloaded byte against its source.
function checkZip(zip, pkg) {
  const footer = zip.length - 22
  assert.equal(zip.readUInt32LE(footer), 0x06054b50)
  assert.equal(zip.readUInt16LE(footer + 10), 3)
  let offset = zip.readUInt32LE(footer + 16)
  const files = new Map([['video.mp4', pkg.videoPath], ['cover.jpg', pkg.coverPath], ['copy.txt', pkg.copyPath]])
  for (let i = 0; i < 3; i++) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50)
    const nameLength = zip.readUInt16LE(offset + 28)
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength)
    const local = zip.readUInt32LE(offset + 42)
    assert.equal(zip.readUInt32LE(local), 0x04034b50)
    const start = local + 30 + nameLength
    const size = zip.readUInt32LE(offset + 24)
    assert.ok(files.has(name) && size > 0 && zip.subarray(start, start + size).equals(fs.readFileSync(files.get(name))))
    files.delete(name)
    offset += 46 + nameLength
  }
  assert.equal(offset, footer)
  const copyText = fs.readFileSync(pkg.copyPath, 'utf8')
  assert.ok(copyText.includes(copy.body))
  assert.match(copyText, /审核提示.*人工核对/)
}

async function runPipeline(base, media, calls) {
  let cookie = ''
  async function api(route, body) {
    const response = await fetch(base + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    assert.ok(response.ok, route + ' HTTP ' + response.status)
    if (route === 'auth/login') cookie = response.headers.get('set-cookie').split(';')[0]
    return response.headers.get('content-type')?.startsWith('application/json') ? response.json() : response
  }
  await api('auth/login', { password: process.env.APP_PASSWORD })
  const { account } = await api('accounts', {
    platform: 'douyin', name: '预验', positioning: '音频制作'
  })
  const { packages } = await api('submissions', {
    sourceUrl: media + '/sample.mp4', sourceRights: 'owned',
    targets: [{ accountId: account.id, platform: account.platform }]
  })
  const id = packages[0].id
  const action = 'inbox/' + id + '/action'
  const details = 'packages/' + id
  let { package: pkg } = await api(action, { action: 'do' })
  // An in-flight transcription must not overwrite new work submitted from the phone.
  const other = await api('accounts', { platform: 'youtube', name: '第二个账号' })
  const deadline = Date.now() + 90000
  while (['queued', 'processing'].includes(pkg.status) && Date.now() < deadline) {
    await wait(1000)
    pkg = (await api(details)).package
  }
  if (calls.error) throw calls.error
  assert.equal(pkg.status, 'ready_for_review', pkg.error?.message || '处理未进入待审核状态')
  assert.deepEqual(calls, ['chunk-000000.wav', 'chunk-000000.wav', 'chunk-000001.wav', 'rewrite'])
  const step = pkg.processing.steps.find(item => item.name === 'transcription')
  assert.equal(step.chunks, 2)
  assert.equal(step.characters, lines.join('').length)
  assert.ok((await api('accounts')).accounts.some(item => item.id === other.account.id))
  assert.equal(pkg.title, copy.title)
  assert.deepEqual(pkg.tags, copy.tags)
  const archive = await api(details + '/download?file=zip')
  assert.equal(archive.headers.get('content-type'), 'application/zip')
  checkZip(Buffer.from(await archive.arrayBuffer()), pkg)
  await api(action, { action: 'send' })
  const reviewed = await api(details)
  assert.equal(reviewed.package.deliveryStatus, 'downloaded')
  assert.equal(reviewed.package.status, 'manual_publish')
  assert.equal(reviewed.events.at(-1).action, 'send')
  console.log(JSON.stringify({
    provider: 'local mock', model: step.model, chunks: step.chunks, characters: step.characters,
    firstChunkRetries: 1, zipEntries: 3, review: reviewed.package.status
  }))
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-media-'))
  let mock, app
  try {
    // Isolate the store, commands and credentials before spawning tools or loading the server.
    Object.assign(process.env, {
      HOST: host, PORT: '0', DOTENV_FILE: path.join(dir, '.env'), APP_PASSWORD: randomBytes(24).toString('hex'),
      DATA_FILE: path.join(dir, 'store.json'), PROCESSING_DIR: path.join(dir, 'processing'),
      TRANSCRIPT_PROVIDER_COMMAND: '', REWRITE_PROVIDER_COMMAND: '', NO_PROXY: host
    })
    for (const key of ['ZHIPU_API_BASE', 'ZHIPU_API_KEY', 'ZHIPU_TRANSCRIPT_MODEL', 'ZHIPU_REWRITE_MODEL', 'TRANSCRIPT_CHUNK_SECONDS']) delete process.env[key]
    const sample = path.join(dir, 'sample.mp4')
    execFileSync(process.env.FFMPEG_BIN || 'ffmpeg', [
      '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000', '-t', '40',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', sample
    ], { timeout: 60000, windowsHide: true })
    const calls = []
    mock = fixture(fs.readFileSync(sample), calls)
    const media = await listen(mock)
    fs.writeFileSync(process.env.DOTENV_FILE, 'ZHIPU_API_KEY=media-check-only\nZHIPU_API_BASE=' + media + '\n')
    const { createServer } = require('../src/server')
    assert.equal(process.env.ZHIPU_API_BASE, media)
    app = createServer()
    await runPipeline(await listen(app), media, calls)
  } finally {
    for (const server of [app, mock]) {
      server?.close()
      server?.closeAllConnections?.()
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

main().catch(error => {
  console.error('本机媒体预验失败', error.message)
  process.exitCode = 1
})
