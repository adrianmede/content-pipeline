# 内容流水线

手机通过 Cloudflare Tunnel 提供的 HTTPS PWA 发链接，电脑在本地处理，按账号风格生成一账号一平台的发布包，用户审核后本人发布。

当前已实现一期可运行的本地服务，包含投稿、收件箱和账号三页、口令会话、账号与目标校验、双层状态持久化、包级审核动作和发布包下载。`做这条` 进入异步下载、转码、抽帧、抽音频分片、智谱转写和智谱文案改写链路，必须配置 `yt-dlp`、`ffmpeg` 和本机环境变量 `ZHIPU_API_KEY`。智谱默认使用 `glm-asr-2511` 与 `glm-4-flash`，音频默认按 30 秒分片，可用 `TRANSCRIPT_CHUNK_SECONDS` 调整。服务启动时会读取项目根目录 `.env`，已有系统环境变量优先。智谱请求遇到 429 或 5xx 会有限重试。也可以同时配置 `TRANSCRIPT_PROVIDER_COMMAND` 和 `REWRITE_PROVIDER_COMMAND` 覆盖默认 Provider，命令分别接收输入路径、账号资料 JSON 和输出路径。未配置智谱 Key 且没有同时配置两个自定义命令时，任务会进入 `failed` 并保留明确错误原因，不会生成模板或占位发布包。处理成功后可预览标题、正文和标签，并分别下载真实视频、封面、`copy.txt`、ZIP 和审核记录。

启动前复制 `.env.example` 并设置强口令、`ZHIPU_API_KEY` 和处理命令，再运行 `npm start`。服务默认只监听 `127.0.0.1:8787`，使用 `cloudflared tunnel --url http://127.0.0.1:8787` 作为零成本 quick tunnel。应用启用 HttpOnly、SameSite 会话 Cookie、过期会话和请求限流。quick tunnel 地址会变化且不能配置 Cloudflare Access。平台账号密码不进入服务，应用不模拟登录，也不自动发帖。投稿状态和发布包状态分别持久化，不能用一套状态互相覆盖。
