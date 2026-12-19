# Cloudflare Tunnel 真机预验记录

## 方案

当前选择零成本 quick tunnel。它使用临时 HTTPS 地址，不提供 Cloudflare Access，因此本地应用必须启用强口令、HttpOnly 会话 Cookie、限流和过期会话保护。需要稳定地址或 Access 时再切换 named tunnel。

## 结果

未通过，暂不能进入业务代码开发。

## 检查时间

2026-12-19 20:08（Asia/Shanghai）

## 已检查项

- [ ] 电脑已安装并登录 `cloudflared`。当前命令不可用，尚未安装。
- [ ] Tunnel 已指向本机回环服务并提供 HTTPS 地址。
- [ ] 应用强口令、HttpOnly 会话 Cookie 和限流保护已启用并通过检查。
- [ ] 手机无需安装客户端即可打开 HTTPS 入口。
- [ ] 停止 Tunnel 后手机无法访问。
- [ ] 未通过访问控制的请求无法进入服务。
- [ ] 本地服务没有公网裸端口。

## 结论

当前缺少 `cloudflared`、Tunnel 配置和手机现场测试，无法完成 quick tunnel 真机预验。完成安装、启动 quick tunnel、强口令会话、手机访问和停止 Tunnel 拒绝访问检查前，不写业务代码，也不宣称预验通过。quick tunnel 不支持 Cloudflare Access，这一限制已记录。

记录中不保存设备标识、IP、口令或密钥。
