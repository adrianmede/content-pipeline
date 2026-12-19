# 内容流水线

手机通过 Cloudflare Tunnel 提供的 HTTPS PWA 发链接，电脑在本地处理，按账号风格生成一账号一平台的发布包，用户审核后本人发布。

当前已实现一期可运行的本地服务，包含投稿、收件箱和账号三页、口令会话、账号与目标校验、双层状态持久化、包级审核动作和发布包下载。`做这条` 进入异步下载、转码、抽帧、转写和文案改写链路，必须配置 `yt-dlp` 和 `ffmpeg`。转写和文案改写默认使用内置本地 Provider，也可以通过 `TRANSCRIPT_PROVIDER_COMMAND` 和 `REWRITE_PROVIDER_COMMAND` 替换。任一下载或转码能力执行失败都会进入 `failed` 并保留错误原因，不会生成占位发布包。处理成功后可预览标题、正文和标签，并分别下载真实视频、封面、`copy.txt`、ZIP 和审核记录。

启动前复制 `.env.example` 并设置强口令和处理命令，再运行 `npm start`。服务默认只监听 `127.0.0.1:8787`，使用 `cloudflared tunnel --url http://127.0.0.1:8787` 作为零成本 quick tunnel。应用启用 HttpOnly、SameSite 会话 Cookie、过期会话和请求限流。quick tunnel 地址会变化且不能配置 Cloudflare Access。平台账号密码不进入服务，应用不模拟登录，也不自动发帖。投稿状态和发布包状态分别持久化，不能用一套状态互相覆盖。
