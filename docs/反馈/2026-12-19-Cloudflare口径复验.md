# 有条件通过（文档口径，2026-12-19 20:20 复验 ff08c9d）

远程通道改 Cloudflare Tunnel 已全仓统一：AGENTS.md、技术方案、阶段一派活单三处口径一致，技术方案无 Tailscale 残留；回环绑定、HTTPS、Access 访问控制、停 Tunnel 拒绝访问、本地口令+HttpOnly Cookie 都写死了。预验未过不写业务代码的闸门保留。

预验时必须先确认一件事（影响零成本前提）：
- Cloudflare Access 只对绑定在 Cloudflare 上的自有域名生效；免费的 quick tunnel（trycloudflare 临时地址）地址每次变、且挂不了 Access。若用户没有域名，方案要二选一写明：买个便宜域名走 named tunnel+Access（年费几十元），或 quick tunnel+本地强口令（零成本但地址会变、安全性弱一档）。预验记录里写清选了哪条，不要默认 Access 能用。

下一步：用户电脑+手机做 Tunnel 真机预验，结果写 docs/反馈/，通过后再开工业务代码。

## 方案选择

- [x] 当前选择零成本 quick tunnel + 应用强口令、HttpOnly 会话 Cookie 和限流。
- [x] 已明确 quick tunnel 地址会变化，且不能配置 Cloudflare Access。
- [ ] 若需要稳定地址或 Access，改用绑定自有域名的 named tunnel 后重新预验。
