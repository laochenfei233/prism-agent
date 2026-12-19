# @prism/prism-pocket

[English](README.md) | 中文

口袋里的 Prism：把 Web 表面变成手机可用的远程控制台，让六个 IM 渠道的聊天机器人驱动工作区（另外三个渠道交给上游 connector），agent 也能主动叫你回来。

一个纯客户端补丁插件——不改 Web 应用本体。所有适配只锚定应用自己声明的 `[data-slot]` 接缝，锚点缺失时按特性降级，桌面端体验完全不受影响。

## 功能

**移动适配**（窄屏 + 触摸指针时激活，或 URL 带 `?pocket=1`）：

- 左边缘内滑以覆盖层抽屉打开侧栏；浏览器返回手势先关抽屉而不是离开页面；抽屉内的任何导航都会收起它。
- 通过 `visualViewport` 跟踪软键盘：键盘弹起时顶栏让位、输入坞保持可见，并尊重 safe-area inset。
- 触摸键盘上普通 `Enter` 换行（IME 组合与修饰键组合不受影响）。
- 输入区控制行横向滚动而不是换行；消息内表格横向滚动；禁用误触缩放与橡皮筋滚动。

**通知**：

- agent 请求批准或提出问题时弹出页内卡片；页面隐藏时发系统 `Notification`；运行失败经 `api-session/error` 同样提醒。
- 页面关闭后走 Web Push（RFC 8291/8292，`node:crypto` 实现，不引入推送库），覆盖批准、提问、回合完成与运行失败。订阅与 VAPID 密钥对存于 DSH home 的 `pocket/` 目录。
- 可选 Bark 通道（`barkUrl` 配置），为未安装 PWA 的 iOS 提供推送。

**Bot 渠道**（六个 bot 渠道，在「口袋」设置页配置；另有三张卡片委托给上游 connector）：

- Telegram、Discord、Slack、QQ 走出站连接——本机发起的 WebSocket 长连接或轮询，无需公网 IP、无需隧道。
- 微信（公众号/测试号）、WhatsApp（Cloud API）经插件在 webserver 上注册的签名回调路由接收；页面给出需登记的回调地址与可达性提示（Tailscale Funnel 或你自己的反向代理）。
- 飞书/Lark、钉钉、企业微信由上游 CLI connector 实现（`dsh-feishu`/`dsh-dingtalk`/`dsh-wecom`，分别封装 lark-cli/dws/wecom-cli）：卡片只标注实现来源、不保存任何凭据，账号在 Plugins 页连接，模型经 connector 的技能收发消息，口袋不再把它们收到的消息投递进会话。
- 渠道下的消息驱动**角色**：凭据仍是渠道级一条连接，渠道下可建多个角色，各自带人设（注入该角色绑定会话的系统提示）、独立认领码与会话绑定；渠道卡片可新建/删除角色、编辑人设。右键侧栏会话或在 Bot 渠道面板点「接入会话」打开向导：选通道 → 选/建角色 → 人设与可选定时巡检。入站消息按聊天路由到角色，一个会话全库只能被一个角色绑定。
- 绑定只认操作者：在聊天里发送该角色的 `/start <认领码>`（认领码显示在对应渠道卡片上，渠道不会再因第一条消息而自动绑定；客户端已预绑会话的角色，聊天认领时保留所选会话），`/new` 从你已操作的任意聊天重绑，`/stop` 在 agent 暴露中止入口时中止回合，`/patrol` 与 `/patrol off` 查看或清除该会话的定时巡检，`/help` 列出命令。注意：在群里认领后，该群的**任何成员** @机器人 都能驱动这个会话——不要把带敏感工作区的角色认领进公共群。回复按渠道限制分块回到绑定的聊天；待处理的审批和提问以编号选项送达——`1`/`y` 批准、`2`/`n` 拒绝、数字选择提问选项，120 秒沉默则交回应用自身界面。
- 媒体收发：入站图片、文件与语音进入会话（语音暂以文件入库，转写按 provider 可用性降级；陌生聊天的媒体不会下载）；agent 交付的文件与图片经各平台媒体 API 回传聊天，不支持该类型的渠道降级为文本通知。群聊里只有 @机器人（或回复机器人）才触发；Telegram 群聊需关闭 privacy mode 或将机器人设为群管理员。
- 长任务与定时巡检：超过 `pocket.progressUpdates.startAfterMs`（默认 90 秒）的回合按 `intervalMs`（默认 120 秒）把「仍在执行:<最近工具>」发回聊天，回合结束即停；定时巡检基于宿主调度服务，按每天/每小时/cron 把提示词投进绑定会话，结果经普通回复链路自动回到聊天。
- 凭据与角色存于 DSH home 的 `pocket/bots.json`（mode 0600，版本 2；旧文件自动迁移为默认角色），密钥绝不出现在任何路由响应里；渠道卡片逐字段报告是否已保存值。`测试` 只做最便宜的凭据探测，不发消息。在飞书/钉钉/企业微信还是 bot 渠道时写下的文件，会在下次加载时丢掉这三条记录。

**远程访问：局域网优先，Tailscale 或稳定隧道兜底**：

- 「口袋」设置分区提供三种通道，默认走局域网：它找出本机的私有 IPv4 地址（优先 192.168 段），服务只要绑定到该地址，手机就能直接用 `http://<地址>:<端口>/`——围栏本来就接受监听器自己的绑定地址，不需要任何可信条目。桌面版以 `--bind-lan` 启动，由 hub 自己绑定本机私网 IPv4 地址，页面直接给出可信链接与二维码。只监听回环的部署报 `not-bound`；页面随即给出绑定按钮，把探测到的地址现场绑到运行中的服务（`POST /api/pocket/lan/bind`，无需重启），旁边保留可复制的 `prism web --host <地址> --port <端口>` 步骤——操作系统报告但监听器未绑定的地址会被扣下，因为指向无人监听端口的链接只会让手机得到连接超时。
- Tailscale：探测本机 CLI，回答手机现在能不能打开；它直接请求对外地址而不是从配置推断，因此围栏拒绝和代理缺失会读出不同结论；能打开时给出可复制的已登录链接——手机用其中的登录令牌换取会话 Cookie——打不开时列出还缺的步骤（`tailscale serve`，以及 profile 里把 ts.net 域加进 `trustedHosts`）。
- Cloudflare 隧道或任意稳定 HTTPS 域名：填入命名隧道对外提供的地址。页面报告 cloudflared 探测结果，打印 `cloudflared tunnel run <name>` 与首次连通性测试 `cloudflared tunnel --url http://127.0.0.1:<port>`，并打印该域名的 `trustedHosts` 条目；只有探测被应答且未被围栏拒绝时，地址才算就绪。内核信任策略只读不改。

**手机接入由所有者放行，绝不默认登录——凭一张票据二维码，或一条获批的申请**：

- **扫码登录**：二维码编码的是指向页面所示地址的一次性登录 URL，手机扫码即登录，无需批准。页面在打开时、切换登录方式或通道时、以及点 `刷新二维码` 时铸造票据；两分钟一到，二维码即被收起。
- **配对码登录**：二维码编码的是干净接入页（`/pocket-pair`），不是登录链接。手机在自己的浏览器里生成票据，显示主机下发的 8 位接入码并等待；无论处于哪种登录方式，口袋页面都会列出这条申请（接入码、来源地址、剩余分钟），只有点 `允许` 才会交出登录 URL。
- 两种凭证里都是一次性令牌：手机兑换一次换到通常的 30 天浏览器 Cookie，再次打开只得到登录页，令牌两分钟后失效。两个二维码都不携带进程启动令牌。
- 待批票据只存在内存里——重启即清空——所以申请的痕迹不会留在磁盘上；拒绝、取消、过期都不产生登录。复制已登录链接仍作为手工兜底保留，它是可复用的启动令牌，按密码对待。
- 三条匿名路由不在 `/api` 下，读 body 之前先过 Host/Origin 栅栏，只收 JSON，body 上限 1 KiB，待批池上限 16 条。

**PWA 安装**：manifest、图标与 service worker 由插件自身路由提供，浏览器半在运行时注入标签，手机浏览器即可把 Prism 添加到主屏幕。

## 安装

桌面运行时自动携带本插件。源码 web profile 手动安装：

```sh
cd plugins/prism-pocket && node ../../node_modules/tsdown/dist/run.mjs --config tsdown.config.ts
prism plugin --profile web add link:<absolute path to plugins/prism-pocket>
```

用 `link:` 安装时 profile 直接读取当前检出；只写路径会装入一份副本，而构建前生成的副本没有可导入的 `lib/`。

## 配置（`cordis.yml`）

```yaml
pocket:
  pushEnabled: true          # deliver push notifications at all
  notifyTurnComplete: true   # notify on clean turn completion, not just blocking asks
  barkUrl: https://api.day.app/<device-key>   # optional Bark relay
```

## 说明与限制

- webserver 设计上拒绝通配符绑定与未知 Host/Origin；设置分区会解释所选路径对应的确切命令。浏览器在非 localhost 源上要求 HTTPS 才能使用推送与 service worker，Tailscale `serve` 与命名隧道都提供它。
- 绑定局域网地址等于把整个应用暴露给该网段；放行手机的是扫码登录二维码或一条获批的配对，复制的登录链接则两者都不需要，而扫码登录二维码在两分钟内谁先扫到就放行谁。手机用明文 `http` 打开时也拿不到 service worker、推送与主屏安装——这些需要 Tailscale 或隧道提供的 HTTPS。
- 插件从不启动、停止或配置 Tailscale 与隧道进程，也不读取隧道凭据；随机域名的临时隧道过不了围栏，页面存下的是命名隧道的稳定域名。
- iOS 主屏图标退化为截图（Safari 不支持 SVG 触摸图标）；PNG 图标是后续项。
- service worker 自持一份极小的中英文案表，因为它活在客户端上下文之外。
