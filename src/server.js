const http = require('http')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

function loadDotEnv(file = process.env.DOTENV_FILE || path.join(process.cwd(), '.env')) {
  if (!fs.existsSync(file)) return
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    process.env[match[1]] = value
  }
}
loadDotEnv()

const HOST = process.env.HOST || '127.0.0.1'
if (!['127.0.0.1', 'localhost'].includes(HOST)) throw new Error('HOST 必须是本机回环地址')
const PORT = Number(process.env.PORT || 8787)
const DATA_FILE = process.env.DATA_FILE || path.join(process.cwd(), 'data', 'store.json')
const APP_PASSWORD = process.env.APP_PASSWORD || ''
const SESSION_TTL_MS = 8 * 60 * 60 * 1000
const MAX_BODY_BYTES = 1024 * 1024
const ALLOWED_PLATFORMS = new Set(['douyin', 'video号', 'xiaohongshu', 'tiktok', 'instagram', 'youtube'])
const sessions = new Map()
const attempts = new Map()
const PROCESSING_DIR = path.resolve(process.env.PROCESSING_DIR || path.join('data', 'processing'))

function now() { return new Date().toISOString() }
function id(prefix) { return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}` }
function emptyStore() { return { accounts: [], submissions: [], packages: [], events: [], performance: [] } }
function ensureStore() { if (!fs.existsSync(DATA_FILE)) { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); fs.writeFileSync(DATA_FILE, JSON.stringify(emptyStore(), null, 2)) } }
function readStore() { ensureStore(); return { ...emptyStore(), ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) } }
function writeStore(store) { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); const temp = `${DATA_FILE}.${process.pid}.tmp`; fs.writeFileSync(temp, JSON.stringify(store, null, 2)); fs.renameSync(temp, DATA_FILE) }
function send(res, status, body, headers = {}) { const isBuffer = Buffer.isBuffer(body); const payload = typeof body === 'string' || isBuffer ? body : JSON.stringify(body); res.writeHead(status, { 'content-type': isBuffer ? 'application/octet-stream' : typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', ...headers }); res.end(payload) }
function fail(res, status, code, message) { return send(res, status, { ok: false, error: { code, message } }) }
function parseCookies(req) { return Object.fromEntries(String(req.headers.cookie || '').split(';').map((item) => item.trim().split('=').map(decodeURIComponent)).filter((item) => item[0])) }
function sessionFor(req) { const token = parseCookies(req).session; const session = token && sessions.get(token); if (!session || session.expiresAt < Date.now()) { if (token) sessions.delete(token); return null } return session }
function requireSession(req, res) { const session = sessionFor(req); if (!session) { fail(res, 401, 'AUTH_REQUIRED', '请先登录'); return null } return session }
function rateLimited(req, bucket = 'normal', limit = 120) { const key = `${bucket}:${req.socket.remoteAddress || 'local'}`; const current = attempts.get(key) || { count: 0, resetAt: Date.now() + 60_000 }; if (current.resetAt <= Date.now()) { current.count = 0; current.resetAt = Date.now() + 60_000 }; current.count += 1; attempts.set(key, current); return current.count > limit }
function readBody(req) { return new Promise((resolve, reject) => { let raw = ''; req.on('data', (chunk) => { raw += chunk; if (Buffer.byteLength(raw) > MAX_BODY_BYTES) reject(new Error('body too large')) }); req.on('end', () => { if (!raw) return resolve({}); try { resolve(JSON.parse(raw)) } catch { reject(new Error('invalid json')) } }); req.on('error', reject) }) }
function accountValid(account) { return account && typeof account.platform === 'string' && ALLOWED_PLATFORMS.has(account.platform) && typeof account.name === 'string' && account.name.trim() }
function validateTargets(targets, accounts) { if (!Array.isArray(targets) || targets.length === 0) return '至少选择一个账号目标'; const seen = new Set(); for (const target of targets) { const account = accounts.find((item) => item.id === target.accountId && item.status !== 'disabled'); if (!account || target.platform !== account.platform || !ALLOWED_PLATFORMS.has(target.platform)) return '目标账号不存在、已停用或平台不匹配'; const key = `${target.accountId}:${target.platform}`; if (seen.has(key)) return '同一账号和平台不能重复'; seen.add(key) }; return '' }
function packageForTarget(submission, target, account) { return { id: id('pkg'), submissionId: submission.id, accountId: account.id, platform: target.platform, videoPath: '', coverPath: '', title: '', body: '', tags: [], previewStatus: 'pending', deliveryStatus: 'pending', reviewStatus: 'new', status: 'new', createdAt: now(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() } }
function aggregate(submission, packages) { const owned = packages.filter((item) => item.submissionId === submission.id); if (!owned.length) return 'new'; if (owned.some((item) => item.status === 'processing')) return 'processing'; if (owned.some((item) => item.status === 'changes_requested')) return 'changes_requested'; if (owned.some((item) => item.status === 'ready_for_review')) return 'ready_for_review'; if (owned.some((item) => item.status === 'failed')) return 'failed'; if (owned.some((item) => item.status === 'queued')) return 'queued'; if (owned.every((item) => item.status === 'published')) return 'published'; if (owned.some((item) => item.status === 'manual_publish')) return 'manual_publish'; if (owned.every((item) => item.status === 'discarded')) return 'discarded'; return 'new' }
function recordEvent(store, packageId, action, comment, actor = 'local-user') { store.events.push({ id: id('evt'), packageId, action, comment: comment || '', actor, createdAt: now() }) }
function actionPackage(store, pkg, action, comment) { const transitions = { do: ['new', 'failed', 'changes_requested'], retry: ['failed'], send: ['ready_for_review'], change: ['ready_for_review'], discard: ['new', 'queued', 'failed', 'changes_requested', 'ready_for_review'], confirm_published: ['manual_publish'] }; if (!transitions[action] || !transitions[action].includes(pkg.status)) return '当前状态不允许该操作'; const next = { do: 'queued', retry: 'queued', send: 'manual_publish', change: 'changes_requested', discard: 'discarded', confirm_published: 'published' }[action]; pkg.status = next; pkg.reviewStatus = next; pkg.updatedAt = now(); recordEvent(store, pkg.id, action, comment); return '' }
function runCommand(command, args, options = {}) { return new Promise((resolve, reject) => { const child = spawn(command, args, { cwd: options.cwd, windowsHide: true }); let stdout = ''; let stderr = ''; const timer = setTimeout(() => { child.kill(); reject(new Error(`${command} 超时`)) }, options.timeoutMs || 10 * 60 * 1000); child.stdout.on('data', (chunk) => { stdout += chunk }); child.stderr.on('data', (chunk) => { stderr += chunk }); child.on('error', (error) => { clearTimeout(timer); reject(error) }); child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve({ stdout, stderr }); else reject(new Error(`${command} 退出码 ${code}: ${stderr.slice(-500)}`)) }) }) }
async function fetchWithTimeout(url, options = {}, timeoutMs = 120000) {
  if (typeof fetch !== 'function') throw new Error('FETCH_UNAVAILABLE: 当前 Node 版本不支持 fetch')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try { return await fetch(url, { ...options, signal: controller.signal }) } catch (error) { if (error.name === 'AbortError') throw new Error(`PROVIDER_TIMEOUT: ${url}`); throw error } finally { clearTimeout(timer) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function fetchProviderWithRetry(url, options = {}, timeoutMs = 120000, maxAttempts = 3) {
  let lastError
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, options, timeoutMs)
      if ((response.status === 429 || response.status >= 500) && attempt < maxAttempts) {
        await response.arrayBuffer().catch(() => undefined)
        await sleep(250 * (2 ** (attempt - 1)))
        continue
      }
      return response
    } catch (error) {
      lastError = error
      if (attempt < maxAttempts) await sleep(250 * (2 ** (attempt - 1)))
      else throw error
    }
  }
  throw lastError || new Error('PROVIDER_REQUEST_FAILED')
}
function zhipuSettings() {
  const apiKey = String(process.env.ZHIPU_API_KEY || '').trim()
  if (!apiKey) throw new Error('ZHIPU_API_KEY_REQUIRED: 未配置智谱 API Key，请设置本地环境变量 ZHIPU_API_KEY')
  const base = String(process.env.ZHIPU_API_BASE || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/$/, '')
  return { apiKey, base, transcriptModel: process.env.ZHIPU_TRANSCRIPT_MODEL || 'glm-asr-2512', rewriteModel: process.env.ZHIPU_REWRITE_MODEL || 'glm-4-flash' }
}
async function readProviderResponse(response) {
  const raw = await response.text()
  let payload
  try { payload = raw ? JSON.parse(raw) : {} } catch { payload = { text: raw } }
  if (!response.ok) {
    const detail = payload.error && (payload.error.message || payload.error.code) || payload.message || raw.slice(0, 500)
    throw new Error(`ZHIPU_API_ERROR: HTTP ${response.status} ${detail}`)
  }
  return payload
}
function responseText(payload) {
  if (typeof payload.text === 'string' && payload.text.trim()) return payload.text.trim()
  if (typeof payload.transcript === 'string' && payload.transcript.trim()) return payload.transcript.trim()
  if (payload.data && typeof payload.data.text === 'string' && payload.data.text.trim()) return payload.data.text.trim()
  const choice = payload.choices && payload.choices[0]
  if (choice && choice.message && typeof choice.message.content === 'string') return choice.message.content.trim()
  if (choice && typeof choice.text === 'string') return choice.text.trim()
  throw new Error('ZHIPU_EMPTY_RESPONSE: 智谱 Provider 未返回文字内容')
}
async function zhipuTranscript(audioInput, outputPath) {
  const settings = zhipuSettings()
  const audioPaths = (Array.isArray(audioInput) ? audioInput : [audioInput]).filter(Boolean)
  if (!audioPaths.length) throw new Error('AUDIO_INPUT_REQUIRED: 未找到抽取后的音频分片')
  const texts = []
  for (const audioPath of audioPaths) {
    const form = new FormData()
    form.append('model', settings.transcriptModel)
    form.append('file', new Blob([fs.readFileSync(audioPath)], { type: 'audio/wav' }), path.basename(audioPath))
    const response = await fetchProviderWithRetry(`${settings.base}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${settings.apiKey}` }, body: form })
    const payload = await readProviderResponse(response)
    texts.push(responseText(payload))
  }
  const transcript = { provider: 'zhipu', model: settings.transcriptModel, chunks: audioPaths.length, text: texts.join('\n'), requiresReview: true, generatedAt: now() }
  fs.writeFileSync(outputPath, JSON.stringify(transcript, null, 2))
  return transcript
}
function parseJsonContent(content) {
  const text = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try { return JSON.parse(text) } catch { throw new Error('ZHIPU_INVALID_REWRITE: 智谱改写结果不是有效 JSON') }
}
function forbiddenMatches(copy, forbiddenWords) {
  const words = Array.isArray(forbiddenWords) ? forbiddenWords.map((item) => String(item).trim()).filter(Boolean) : []
  const haystack = [copy.title, copy.body, ...(Array.isArray(copy.tags) ? copy.tags : [])].join('\n')
  return words.filter((word) => haystack.includes(word))
}
async function extractAudioChunks(ffmpeg, videoPath, packageDir) {
  // A retry must never append stale chunks from an earlier attempt.
  const seconds = Number(process.env.TRANSCRIPT_CHUNK_SECONDS || 25)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30) {
    throw new Error('INVALID_CHUNK_SECONDS: TRANSCRIPT_CHUNK_SECONDS 必须是 1 到 30 的整数')
  }
  const audioDir = fs.mkdtempSync(path.join(packageDir, 'audio-'))
  // Align PCM packets to exact 100 ms boundaries so even 30 s never rounds up.
  await runCommand(ffmpeg, [
    '-nostdin', '-i', videoPath, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000',
    '-af', 'aresample=16000,asetnsamples=n=1600:p=0,asetpts=N/SR/TB',
    '-c:a', 'pcm_s16le', '-f', 'segment', '-segment_time', String(seconds),
    '-reset_timestamps', '1', path.join(audioDir, 'chunk-%06d.wav')
  ], { cwd: packageDir })
  const chunks = fs.readdirSync(audioDir).filter(name => /^chunk-\d+\.wav$/.test(name)).sort()
  if (!chunks.length) throw new Error('AUDIO_CHUNKS_MISSING: ffmpeg 未生成音频分片')
  return chunks.map(name => path.join(audioDir, name))
}
async function zhipuRewrite(transcriptPath, context, outputPath) {
  const settings = zhipuSettings()
  const transcript = JSON.parse(fs.readFileSync(transcriptPath, 'utf8'))
  const prompt = [
    '你是短视频内容编辑。请根据以下转写正文和账号资料，生成适合发布前人工审核的中文文案。',
    '严格只返回 JSON，不要 Markdown，字段必须是 title（字符串）、body（字符串）、tags（字符串数组）。',
    `账号定位：${context.positioning || ''}`,
    `目标受众：${context.audience || ''}`,
    `标题套路：${JSON.stringify(context.titlePatterns || [])}`,
    `禁用词：${JSON.stringify(context.forbiddenWords || [])}`,
    `优质选题：${JSON.stringify(context.goodTopics || [])}`,
    `转写正文：${transcript.text || ''}`
  ].join('\n')
  const response = await fetchProviderWithRetry(`${settings.base}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: settings.rewriteModel, temperature: 0.7, messages: [{ role: 'system', content: '只输出符合要求的 JSON。' }, { role: 'user', content: prompt }] }) })
  const payload = await readProviderResponse(response)
  const content = responseText(payload)
  const result = parseJsonContent(content)
  if (!result || typeof result.title !== 'string' || typeof result.body !== 'string' || !Array.isArray(result.tags)) throw new Error('ZHIPU_INVALID_REWRITE: 缺少 title、body 或 tags 字段')
  const matches = forbiddenMatches(result, context.forbiddenWords)
  if (matches.length) throw new Error(`FORBIDDEN_WORDS: 改写结果命中账号禁用词：${matches.join('、')}`)
  const copy = { provider: 'zhipu', model: settings.rewriteModel, title: result.title.trim(), body: result.body.trim(), tags: result.tags.map((item) => String(item).trim()).filter(Boolean).slice(0, 10), requiresReview: true, generatedAt: now() }
  fs.writeFileSync(outputPath, JSON.stringify(copy, null, 2))
  return copy
}
function crc32(buffer) { let crc = 0xffffffff; for (const byte of buffer) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0) }; return (crc ^ 0xffffffff) >>> 0 }
function createZipArchive(outputPath, files) { const locals = []; const centrals = []; let offset = 0; for (const file of files) { const name = Buffer.from(file.name); const data = fs.readFileSync(file.path); const crc = crc32(data); const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28); locals.push(local, name, data); const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0, 8); central.writeUInt16LE(0, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32); central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38); central.writeUInt32LE(offset, 42); centrals.push(central, name); offset += local.length + name.length + data.length }; const centralSize = centrals.reduce((sum, part) => sum + part.length, 0); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20); fs.writeFileSync(outputPath, Buffer.concat([...locals, ...centrals, end])) }
// Media processing spans many requests. Merge only this result into the
// current store, preserving accounts, submissions and other jobs created meanwhile.
function finishProcessing(store, pkg, action, comment) {
  const latest = readStore()
  const current = latest.packages.find(item => item.id === pkg.id)
  if (current) Object.assign(current, pkg)
  const owner = latest.submissions.find(item => item.id === pkg.submissionId)
  if (owner) {
    owner.status = aggregate(owner, latest.packages)
    owner.updatedAt = now()
  }
  recordEvent(store, pkg.id, action, comment)
  latest.events.push(store.events.at(-1))
  writeStore(latest)
}

async function processPackage(store, submission, pkg) {
  const packageDir = path.join(PROCESSING_DIR, submission.id, pkg.id)
  fs.mkdirSync(packageDir, { recursive: true })
  pkg.status = 'processing'
  delete pkg.error
  pkg.processing = { startedAt: now(), steps: [] }
  pkg.updatedAt = now()
  recordEvent(store, pkg.id, 'processing_started', '')
  writeStore(store)
  try {
    if (!submission.sourceUrl) throw new Error('SOURCE_URL_REQUIRED: 未提供原始链接')
    const account = store.accounts.find((item) => item.id === pkg.accountId)
    if (!account) throw new Error('ACCOUNT_NOT_FOUND: 目标账号不存在')
    const ytdlp = process.env.YTDLP_BIN || 'yt-dlp'; const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg'; const transcriptProvider = process.env.TRANSCRIPT_PROVIDER_COMMAND; const rewriteProvider = process.env.REWRITE_PROVIDER_COMMAND
    if (!transcriptProvider || !rewriteProvider) zhipuSettings()
    pkg.processing.steps.push({ name: 'download', startedAt: now() }); await runCommand(ytdlp, ['--no-playlist', '--restrict-filenames', '-o', path.join(packageDir, 'source.%(ext)s'), '--', submission.sourceUrl], { cwd: packageDir }); pkg.processing.steps[0].finishedAt = now()
    const source = fs.readdirSync(packageDir).find((item) => /^source\./.test(item) && !item.endsWith('.json')); if (!source) throw new Error('DOWNLOAD_OUTPUT_MISSING: yt-dlp 未生成视频文件')
    pkg.processing.steps.push({ name: 'transcode', startedAt: now() }); await runCommand(ffmpeg, ['-y', '-i', path.join(packageDir, source), '-c:v', 'libx264', '-c:a', 'aac', path.join(packageDir, 'video.mp4')], { cwd: packageDir }); await runCommand(ffmpeg, ['-y', '-i', path.join(packageDir, 'video.mp4'), '-frames:v', '1', path.join(packageDir, 'cover.jpg')], { cwd: packageDir }); pkg.processing.steps.at(-1).finishedAt = now()
    const transcriptPath = path.join(packageDir, 'transcript.json')
    const step = { name: 'transcription', provider: transcriptProvider ? 'command' : 'zhipu' }
    if (transcriptProvider) {
      pkg.processing.steps.push(step)
      step.startedAt = now()
      await runCommand(transcriptProvider, [path.join(packageDir, 'video.mp4'), transcriptPath], { cwd: packageDir })
    } else {
      const extraction = { name: 'audio_extract', provider: 'ffmpeg', startedAt: now() }
      pkg.processing.steps.push(extraction)
      const chunks = await extractAudioChunks(ffmpeg, path.join(packageDir, 'video.mp4'), packageDir)
      extraction.finishedAt = now()
      Object.assign(step, { startedAt: now(), chunks: chunks.length, model: zhipuSettings().transcriptModel })
      pkg.processing.steps.push(step)
      const transcript = await zhipuTranscript(chunks, transcriptPath)
      step.characters = Array.from(transcript.text.replace(/\s/g, '')).length
    }
    step.finishedAt = now()
    const copyPath = path.join(packageDir, 'copy.json'); pkg.processing.steps.push({ name: 'rewrite', provider: rewriteProvider ? 'command' : 'zhipu', startedAt: now() }); if (rewriteProvider) await runCommand(rewriteProvider, [transcriptPath, JSON.stringify({ positioning: account.positioning, audience: account.audience, titlePatterns: account.titlePatterns, forbiddenWords: account.forbiddenWords, goodTopics: account.goodTopics }), copyPath], { cwd: packageDir }); else await zhipuRewrite(transcriptPath, account, copyPath); const copy = JSON.parse(fs.readFileSync(copyPath, 'utf8')); const forbidden = forbiddenMatches(copy, account.forbiddenWords); if (forbidden.length) throw new Error(`FORBIDDEN_WORDS: 改写结果命中账号禁用词：${forbidden.join('、')}`); pkg.processing.steps.at(-1).finishedAt = now()
    const reviewNotice = copy.requiresReview === false ? '' : '\n\n审核提示：本稿由 AI 生成或改写，发布前必须人工核对事实、版权、禁用词和平台规则。'
    const copyText = `标题：${copy.title || ''}\n\n正文：${copy.body || ''}\n\n标签：${(copy.tags || []).join('、')}${reviewNotice}\n`; const copyTextPath = path.join(packageDir, 'copy.txt'); fs.writeFileSync(copyTextPath, copyText); const archivePath = path.join(packageDir, 'package.zip'); createZipArchive(archivePath, [{ name: 'video.mp4', path: path.join(packageDir, 'video.mp4') }, { name: 'cover.jpg', path: path.join(packageDir, 'cover.jpg') }, { name: 'copy.txt', path: copyTextPath }])
    pkg.videoPath = path.join(packageDir, 'video.mp4'); pkg.coverPath = path.join(packageDir, 'cover.jpg'); pkg.copyPath = copyTextPath; pkg.archivePath = archivePath; pkg.title = String(copy.title || ''); pkg.body = String(copy.body || ''); pkg.tags = Array.isArray(copy.tags) ? copy.tags : []; pkg.previewStatus = 'ready'; pkg.status = 'ready_for_review'; pkg.reviewStatus = 'ready_for_review'; pkg.processing.finishedAt = now(); pkg.updatedAt = now(); finishProcessing(store, pkg, 'processing_completed', `下载、转码、${transcriptProvider ? '自定义转写命令' : '智谱转写'}、${rewriteProvider ? '自定义改写命令' : '智谱改写'}和发布包打包完成，仍需人工审核`)
  } catch (error) { pkg.status = 'failed'; pkg.reviewStatus = 'failed'; pkg.error = { message: error.message, retryable: true, failedAt: now() }; pkg.processing.finishedAt = now(); finishProcessing(store, pkg, 'processing_failed', error.message) }
}
function routeStatic(req, res) { const publicRoot = path.join(__dirname, '..', 'public'); const requested = req.url === '/' || req.url.startsWith('/?') ? 'index.html' : decodeURIComponent(req.url.split('?')[0].replace(/^\//, '')); if (!/^[a-zA-Z0-9._-]+$/.test(requested)) return fail(res, 404, 'NOT_FOUND', '页面不存在'); const file = path.join(publicRoot, requested); if (!fs.existsSync(file)) return fail(res, 404, 'NOT_FOUND', '页面不存在'); const types = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.css': 'text/css; charset=utf-8' }; return send(res, 200, fs.readFileSync(file), { 'content-type': types[path.extname(requested)] || 'application/octet-stream' }) }
async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`)
  const isLogin = req.method === 'POST' && url.pathname === '/api/auth/login'; if (rateLimited(req, isLogin ? 'login' : 'normal', isLogin ? 5 : 120)) return fail(res, 429, 'RATE_LIMITED', '请求过于频繁')
  if (!url.pathname.startsWith('/api/')) return routeStatic(req, res)
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, service: 'content-pipeline', storage: fs.existsSync(DATA_FILE) ? 'ready' : 'empty', host: HOST })
  const secureCookie = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? '; Secure' : ''
  if (req.method === 'POST' && url.pathname === '/api/auth/login') { if (!APP_PASSWORD || APP_PASSWORD === 'replace-with-a-long-local-password') return fail(res, 503, 'PASSWORD_NOT_CONFIGURED', '请先设置 APP_PASSWORD'); const body = await readBody(req).catch(() => null); const supplied = Buffer.from(body && typeof body.password === 'string' ? body.password : ''); const expected = Buffer.from(APP_PASSWORD); if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return fail(res, 401, 'INVALID_PASSWORD', '口令错误'); const token = crypto.randomBytes(32).toString('hex'); sessions.set(token, { expiresAt: Date.now() + SESSION_TTL_MS }); return send(res, 200, { ok: true, expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString() }, { 'set-cookie': `session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secureCookie}` }) }
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') { const token = parseCookies(req).session; if (token) sessions.delete(token); return send(res, 200, { ok: true }, { 'set-cookie': `session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookie}` }) }
  const session = requireSession(req, res); if (!session) return
  // Read the full body before taking a snapshot. Mutations below are synchronous.
  const input = ['POST', 'PATCH'].includes(req.method) ? await readBody(req).catch(() => null) : null
  const parts = url.pathname.split('/').filter(Boolean); const store = readStore()
  if (req.method === 'GET' && url.pathname === '/api/auth/me') return send(res, 200, { ok: true, authenticated: true })
  if (req.method === 'GET' && url.pathname === '/api/accounts') return send(res, 200, { ok: true, accounts: store.accounts })
  if (req.method === 'POST' && url.pathname === '/api/accounts') { const body = input; if (!accountValid(body)) return fail(res, 400, 'INVALID_ACCOUNT', '平台和账号名称必填且平台必须受支持'); const account = { id: id('acct'), platform: body.platform, name: body.name.trim(), positioning: body.positioning || '', audience: body.audience || '', titlePatterns: body.titlePatterns || [], forbiddenWords: body.forbiddenWords || [], goodTopics: body.goodTopics || [], status: 'active', createdAt: now(), updatedAt: now() }; store.accounts.push(account); writeStore(store); return send(res, 201, { ok: true, account }) }
  if (parts[1] === 'accounts' && parts.length === 3 && req.method === 'PATCH') { const account = store.accounts.find((item) => item.id === parts[2]); if (!account) return fail(res, 404, 'ACCOUNT_NOT_FOUND', '账号不存在'); const body = input || {}; Object.assign(account, body, { id: account.id, updatedAt: now() }); if (!accountValid(account)) return fail(res, 400, 'INVALID_ACCOUNT', '平台或账号名称无效'); writeStore(store); return send(res, 200, { ok: true, account }) }
  if (parts[1] === 'accounts' && parts.length === 3 && req.method === 'DELETE') { const account = store.accounts.find((item) => item.id === parts[2]); if (!account) return fail(res, 404, 'ACCOUNT_NOT_FOUND', '账号不存在'); account.status = 'disabled'; account.updatedAt = now(); writeStore(store); return send(res, 200, { ok: true, account }) }
  if (req.method === 'GET' && url.pathname === '/api/submissions') return send(res, 200, { ok: true, submissions: store.submissions.map((item) => ({ ...item, status: aggregate(item, store.packages) })) })
  if (req.method === 'POST' && url.pathname === '/api/submissions') { const body = input || {}; const targetError = validateTargets(body.targets, store.accounts); if (targetError) return fail(res, 400, 'INVALID_TARGETS', targetError); if (!['owned', 'licensed', 'adapted'].includes(body.sourceRights)) return fail(res, 400, 'SOURCE_RIGHTS_REQUIRED', '必须确认自有、已授权或实质改编来源'); const submission = { id: id('sub'), sourceUrl: body.sourceUrl || '', sourceChannel: body.sourceChannel || '', sourceRights: body.sourceRights, targets: body.targets, status: 'new', complianceStatus: 'passed', createdAt: now(), updatedAt: now() }; store.submissions.push(submission); for (const target of body.targets) store.packages.push(packageForTarget(submission, target, store.accounts.find((item) => item.id === target.accountId))); writeStore(store); return send(res, 201, { ok: true, submission: { ...submission, status: aggregate(submission, store.packages) }, packages: store.packages.filter((item) => item.submissionId === submission.id) }) }
  if (req.method === 'GET' && url.pathname === '/api/inbox') return send(res, 200, { ok: true, submissions: store.submissions.map((submission) => ({ ...submission, status: aggregate(submission, store.packages), packages: store.packages.filter((item) => item.submissionId === submission.id) })) })
  if (parts[1] === 'inbox' && parts.length === 4 && parts[3] === 'action' && req.method === 'POST') { const pkg = store.packages.find((item) => item.id === parts[2]); if (!pkg) return fail(res, 404, 'PACKAGE_NOT_FOUND', '发布包不存在'); const body = input || {}; const error = actionPackage(store, pkg, body.action, body.comment); if (error) return fail(res, 409, 'INVALID_TRANSITION', error); const submission = store.submissions.find((item) => item.id === pkg.submissionId); submission.updatedAt = now(); writeStore(store); if (body.action === 'do' || body.action === 'retry') processPackage(store, submission, pkg); return send(res, 202, { ok: true, package: pkg, submission: { ...submission, status: aggregate(submission, store.packages) } }) }
  if (parts[1] === 'submissions' && parts.length === 3 && req.method === 'GET') { const submission = store.submissions.find((item) => item.id === parts[2]); if (!submission) return fail(res, 404, 'SUBMISSION_NOT_FOUND', '投稿不存在'); return send(res, 200, { ok: true, submission: { ...submission, status: aggregate(submission, store.packages), packages: store.packages.filter((item) => item.submissionId === submission.id) } }) }
  if (parts[1] === 'packages' && parts.length === 4 && parts[3] === 'retry' && req.method === 'POST') { const pkg = store.packages.find((item) => item.id === parts[2]); if (!pkg) return fail(res, 404, 'PACKAGE_NOT_FOUND', '发布包不存在'); const error = actionPackage(store, pkg, 'retry', '人工重试'); if (error) return fail(res, 409, 'INVALID_TRANSITION', error); const submission = store.submissions.find((item) => item.id === pkg.submissionId); writeStore(store); processPackage(store, submission, pkg); return send(res, 202, { ok: true, package: pkg }) }
  if (parts[1] === 'packages' && parts.length === 3 && req.method === 'GET') { const pkg = store.packages.find((item) => item.id === parts[2]); if (!pkg) return fail(res, 404, 'PACKAGE_NOT_FOUND', '发布包不存在'); return send(res, 200, { ok: true, package: pkg, events: store.events.filter((item) => item.packageId === pkg.id) }) }
  if (parts[1] === 'packages' && parts.length === 4 && parts[3] === 'download' && req.method === 'GET') { const pkg = store.packages.find((item) => item.id === parts[2]); if (!pkg) return fail(res, 404, 'PACKAGE_NOT_FOUND', '发布包不存在'); const fileType = url.searchParams.get('file') || 'video'; const filePath = fileType === 'cover' ? pkg.coverPath : fileType === 'copy' ? pkg.copyPath : fileType === 'zip' ? pkg.archivePath : fileType === 'metadata' ? '' : pkg.videoPath; if (fileType !== 'metadata' && (!filePath || !fs.existsSync(filePath))) return fail(res, 409, 'PACKAGE_FILE_NOT_READY', '发布包文件尚未生成'); pkg.deliveryStatus = 'downloaded'; pkg.downloadedAt = now(); writeStore(store); if (fileType === 'metadata') return send(res, 200, JSON.stringify({ package: pkg, events: store.events.filter((item) => item.packageId === pkg.id) }), { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${pkg.id}.json"` }); const contentType = fileType === 'cover' ? 'image/jpeg' : fileType === 'copy' ? 'text/plain; charset=utf-8' : fileType === 'zip' ? 'application/zip' : 'video/mp4'; const filename = fileType === 'cover' ? `${pkg.id}-cover.jpg` : fileType === 'copy' ? `${pkg.id}-copy.txt` : fileType === 'zip' ? `${pkg.id}.zip` : `${pkg.id}.mp4`; res.writeHead(200, { 'content-type': contentType, 'content-disposition': `attachment; filename="${filename}"` }); return fs.createReadStream(filePath).pipe(res) }
  if (req.method === 'POST' && url.pathname === '/api/performance') { const body = input || {}; const pkg = store.packages.find((item) => item.id === body.packageId); if (!pkg) return fail(res, 404, 'PACKAGE_NOT_FOUND', '发布包不存在'); store.performance.push({ id: id('perf'), packageId: pkg.id, accountId: pkg.accountId, platform: pkg.platform, publishedAt: body.publishedAt || now(), views: Number(body.views || 0), likes: Number(body.likes || 0), comments: Number(body.comments || 0), saves: Number(body.saves || 0), source: body.source || 'manual', createdAt: now() }); writeStore(store); return send(res, 201, { ok: true }) }
  return fail(res, 404, 'NOT_FOUND', '接口不存在')
}
function createServer() { return http.createServer((req, res) => { handle(req, res).catch((error) => { console.error(error.message); fail(res, 400, 'REQUEST_FAILED', error.message) }) }) }
if (require.main === module) createServer().listen(PORT, HOST, () => console.log(`content-pipeline listening on http://${HOST}:${PORT}`))
module.exports = { createServer, readStore, writeStore, validateTargets, aggregate, actionPackage, processPackage, extractAudioChunks, createZipArchive, zhipuTranscript, zhipuRewrite, parseJsonContent, forbiddenMatches, DATA_FILE }
