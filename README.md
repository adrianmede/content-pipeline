# 内容流水线

手机通过 Cloudflare Tunnel 提供的 HTTPS PWA 发链接，电脑在本地处理，按账号风格生成一账号一平台的发布包，用户审核后本人发布。

当前已完成开工前文档口径修正，尚未开始写业务代码。最终成品固定包含投稿、收件箱和账号三页。页面交互以 [docs/合并Demo-v4.html](docs/合并Demo-v4.html) 为准，业务背景参考 [docs/需求文档.md](docs/需求文档.md)，执行前还要读 [AGENTS.md](AGENTS.md)、[docs/技术方案.md](docs/技术方案.md) 和最新派活单。

当前零成本远程入口选用 `cloudflared tunnel --url http://127.0.0.1:<port>` quick tunnel。手机无需安装客户端，使用临时 Cloudflare HTTPS 地址打开 PWA。quick tunnel 地址会变化，不能配置 Cloudflare Access，应用必须使用强口令、HttpOnly 会话 Cookie、限流和过期会话保护。停止 Tunnel 后入口必须拒绝访问，电脑本地服务不能通过公网裸端口访问。需要稳定地址或 Cloudflare Access 时，切换到绑定自有域名的 named tunnel。平台账号密码不进入服务，应用不模拟登录，也不自动发帖。投稿状态和发布包状态分别持久化，不能用一套状态互相覆盖。
