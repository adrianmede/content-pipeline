# 内容流水线

手机通过 Cloudflare Tunnel 提供的 HTTPS PWA 发链接，电脑在本地处理，按账号风格生成一账号一平台的发布包，用户审核后本人发布。

当前已实现一期可运行的本地服务，包含投稿、收件箱和账号三页、口令会话、账号与目标校验、双层状态持久化、包级审核动作和发布包元数据下载。当前 `做这条` 生成可审核的本地元数据包，yt-dlp、ffmpeg 和外部 Provider 队列作为后续增强，应用不会把未配置的处理能力伪装成已完成。

启动命令为 `APP_PASSWORD='设置强口令' npm start`。服务默认只监听 `127.0.0.1:8787`，使用 `cloudflared tunnel --url http://127.0.0.1:8787` 作为零成本 quick tunnel。应用启用 HttpOnly、SameSite 会话 Cookie、过期会话和请求限流。quick tunnel 地址会变化且不能配置 Cloudflare Access。平台账号密码不进入服务，应用不模拟登录，也不自动发帖。投稿状态和发布包状态分别持久化，不能用一套状态互相覆盖。
