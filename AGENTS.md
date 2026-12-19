# 给本地 GPT/Codex 的规则

- 先读 docs/需求文档.md 和 docs/合并Demo-v4.html，按 Demo v4 交互做成品。需求文档已标记为历史参考，和最新口径冲突时以本文件、docs/技术方案.md 和最新派活单为准
- 电脑端小服务：任务队列接收链接，yt-dlp 下载，ffmpeg 转码/抽帧/烧字幕，语音转写，生成发布包回传
- 成品固定为投稿、收件箱、账号三页。目标使用 `targets`，每个目标只绑定一个账号和一个平台，不做账号列表与平台列表的交叉组合
- 手机入口采用 HTTPS PWA 添加到主屏幕。电脑运行 `cloudflared` Tunnel，手机零安装通过 Cloudflare HTTPS 地址访问。当前零成本路径选用 quick tunnel，使用本地强口令、HttpOnly 会话 Cookie 和限流保护。quick tunnel 地址会变化且不提供 Cloudflare Access，不能把它写成固定入口或等同于 Access。服务只绑定电脑本机回环地址，禁止使用明文 HTTP 或直接暴露本地端口。若以后需要稳定地址和 Access，另行切换到绑定自有域名的 named tunnel
- 投稿 Submission 和发布包 PublishPackage 使用两套独立状态。Submission 只保存聚合状态，PublishPackage 保存每个账号和平台的实际处理、审核和发布状态。两套状态都由服务端持久化
- API 可插拔（文案改写/转写/配音/视觉），Key 只进本地环境变量不进仓库
- 红线：不纯搬运、不模拟登录自动发帖；发布由用户审核后本人操作
- 方案口径修正后按最新派活单推进。最新成品单允许先实现本地业务闭环，Cloudflare Tunnel 真机预验在成品完成后补做并作为交付闸门。预验未通过不得宣称可远程验收，不得越过人工审核和不自动发帖边界
- 反馈在 docs/反馈/，逐条处理；只执行最新一份派活单
