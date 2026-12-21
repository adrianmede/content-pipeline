const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

let stage = '读取本地配置'
async function check() {
  // The server loads the same .env and applies the same model and chunk defaults as production.
  const { extractAudioChunks, zhipuTranscript } = require('../src/server')
  if (!process.env.ZHIPU_API_KEY?.trim()) {
    throw new Error('ZHIPU_API_KEY_REQUIRED')
  }
  if (process.argv.length !== 3) throw new Error('USAGE')
  const video = path.resolve(process.argv[2])
  stage = '检查授权视频文件'
  if (!fs.statSync(video).isFile()) throw new Error('USAGE')
  const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg'
  // Two 25 s chunks alone do not prove the video is longer than 30 s.
  stage = '用 FFmpeg 检查 30 秒处的视频帧'
  const frame = execFileSync(ffmpeg, [
    '-nostdin', '-v', 'error', '-ss', '30', '-i', video, '-map', '0:V:0',
    '-frames:v', '1', '-s', '2x2', '-f', 'rawvideo', 'pipe:1'
  ], { windowsHide: true, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })
  if (!frame.length) throw new Error('SHORT_VIDEO')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-asr-'))
  try {
    stage = '提取音频分片'
    const chunks = await extractAudioChunks(ffmpeg, video, dir)
    if (chunks.length < 2) throw new Error('SHORT_AUDIO')
    stage = '请求智谱转写'
    const result = await zhipuTranscript(chunks, path.join(dir, 'transcript.json'))
    const characters = Array.from(result.text.replace(/\s/g, '')).length
    if (result.chunks !== chunks.length || !characters) throw new Error('EMPTY_TRANSCRIPT')
    console.log(JSON.stringify({ model: result.model, chunks: result.chunks, characters }))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

check().catch(error => {
  // Provider error bodies and FFmpeg diagnostics can contain private data.
  const messages = new Map([
    ['ZHIPU_API_KEY_REQUIRED', 'ZHIPU_API_KEY_REQUIRED：请在本机 .env 或环境变量配置 ZHIPU_API_KEY，未请求智谱。'],
    ['USAGE', '用法：npm run check:asr -- "超过 30 秒的本地授权视频路径"'],
    ['SHORT_VIDEO', '视频必须超过 30 秒，请确认 30 秒处有可解码的画面。'],
    ['SHORT_AUDIO', '音轨不足两片，请使用包含超过 30 秒语音的视频。'],
    ['EMPTY_TRANSCRIPT', '分片数不符或转写正文为空。']
  ])
  const status = /^ZHIPU_API_ERROR: (HTTP \d{3})\b/.exec(error.message)?.[1]
  console.error(messages.get(error.message) || [stage + '失败', status].filter(Boolean).join(' '))
  process.exitCode = 1
})
