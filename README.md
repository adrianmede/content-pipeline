# 内容流水线

手机通过 HTTPS PWA 投稿，电脑下载并处理已授权素材。每个目标绑定一个账号和一个平台，各自生成发布包，投稿显示所有目标的汇总状态。用户在收件箱审核，发布由本人操作。

## 本地启动

1. 安装 Node.js 18 或更高版本、yt-dlp 和具备 H.264、AAC 编码能力的 FFmpeg。把外部命令放到 PATH 或将 `YTDLP_BIN`、`FFMPEG_BIN` 设为可执行文件的绝对路径。
2. 在仓库根目录复制 `.env.example` 为 `.env`，将 `APP_PASSWORD` 改为独立的随机强口令，在本地配置 `ZHIPU_API_KEY`。系统环境变量优先于文件。不要提交密钥、口令和素材。
3. 在仓库根目录运行 `npm start`，默认只监听 `127.0.0.1:8787`。未设置口令或仍使用示例口令时无法登录。
4. 进入账号页设置平台、定位、受众、标题套路和禁用词。投稿时确认素材权利并勾选目标。收件箱点「做这条」，处理完成后核对视频、封面、标题、正文、标签及版权，再下载文件或 ZIP。应用不会登录平台或自动发布。

## 转写和改写

- 默认通过智谱 `glm-asr-2512` 转写，`glm-4-flash` 改写。以前复制过配置的用户请同步更新 `ZHIPU_TRANSCRIPT_MODEL` 或删除旧覆盖项。FFmpeg 提取 16 kHz 单声道 PCM WAV，每片默认 25 秒，`TRANSCRIPT_CHUNK_SECONDS` 只接受 1 到 30 的整数。每次重试使用新分片目录。
- 音频按序转写并合并，遇到 429 或 5xx 最多请求三次。改写结果经过禁用词检查。发布包的 `processing.steps` 中，智谱转写步骤记录模型、分片数与去除空白后的字符数。缺少必要的 Key 会进入 `failed`，具体原因可在包详情查看。
- 可用 `TRANSCRIPT_PROVIDER_COMMAND` 覆盖转写，命令接收视频路径和转写 JSON 输出路径，输出需含 `text`。可用 `REWRITE_PROVIDER_COMMAND` 覆盖改写，命令接收转写 JSON 路径、账号资料 JSON 和文案 JSON 输出路径，输出需含 `title`、`body`、`tags`。两项均覆盖时无需智谱 Key。

## 预验

| 命令 | 验证内容 |
| --- | --- |
| `npm run check` 和 `npm test` | 语法、包状态、缺 Key、转写重试与按序合并、PWA 缓存接管等 |
| `npm run check:media` | 自制 40 秒样片，回环 HTTP、真实 yt-dlp 与 FFmpeg、模拟智谱、审核与 ZIP 校验。独立临时数据，不读取项目 .env，工具路径从系统环境变量或 PATH 获取 |
| `npm run check:asr -- "本地授权视频路径"` | 使用配置中的智谱接口，上传音频，可能产生费用。需提供超过 30 秒且语音足够多片的视频。输出模型、分片数、非空白字数，退出时清理临时音频与转写结果 |

## 手机访问

运行 `cloudflared tunnel --url http://127.0.0.1:8787`，在手机上用它生成的临时 HTTPS 地址打开应用，可添加到主屏幕。quick tunnel 地址会变化，不提供 Cloudflare Access。固定地址及 Access 需要另配自有域名和 named tunnel。请勿将本地端口直接公开。

本地鉴权使用限流、过期会话和 HttpOnly、SameSite Cookie，HTTPS 转发时附加 Secure。新版 Service Worker 安装后立即接管，清理本应用旧缓存，首页和业务接口走网络。交付前仍需真机验证口令锁、投稿到下载、关闭隧道后拒绝访问，详见 [复验回执](docs/反馈/2026-12-20-成品复验4.md)。
