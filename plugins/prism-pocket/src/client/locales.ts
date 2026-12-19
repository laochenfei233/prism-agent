/**
 * Pocket copy. The plugin owns its namespace; the service worker keeps its
 * own minimal table because it lives outside the client context.
 *
 * @module @prism/prism-pocket/client/locales
 */

/** Dictionary namespace owned by this plugin. */
export const NS = 'pocket.settings'

/** Every key the plugin's dictionaries define. */
export type PocketLocaleKey =
  | 'nav'
  | 'phone.title'
  | 'phone.ready'
  | 'phone.blocked.loopback'
  | 'phone.blocked.noTailscale'
  | 'phone.blocked.notServing'
  | 'phone.blocked.untrusted'
  | 'phone.copy'
  | 'phone.copied'
  | 'phone.qr.unavailable'
  | 'phone.qr.credential'
  | 'phone.pairing'
  | 'phone.pairing.rotate'
  | 'phone.pairing.hint'
  | 'access.pending'
  | 'access.from'
  | 'access.unknown'
  | 'access.minutes'
  | 'access.allow'
  | 'access.deny'
  | 'login.mode'
  | 'login.mode.qr'
  | 'login.mode.pairing'
  | 'login.qr.hint'
  | 'login.qr.loading'
  | 'login.qr.expired'
  | 'login.qr.invalid'
  | 'login.qr.empty'
  | 'login.qr.refresh'
  | 'phone.steps'
  | 'step.bind'
  | 'step.bind.hint'
  | 'phone.bind.action'
  | 'phone.bind.working'
  | 'phone.bind.done'
  | 'step.serve'
  | 'step.run'
  | 'step.quick'
  | 'step.trust'
  | 'step.trust.hint'
  | 'step.trust.cli'
  | 'remote.provider'
  | 'remote.provider.lan'
  | 'remote.provider.tailscale'
  | 'remote.provider.tunnel'
  | 'tunnel.label'
  | 'tunnel.placeholder'
  | 'tunnel.save'
  | 'tunnel.saved'
  | 'tunnel.installed'
  | 'tunnel.missing'
  | 'tunnel.hint'
  | 'phone.blocked.noLan'
  | 'phone.blocked.notBound'
  | 'phone.blocked.noTunnelUrl'
  | 'bots.title'
  | 'bots.intro'
  | 'bots.tag.callback'
  | 'bots.connector.tag'
  | 'bots.connector.connected'
  | 'bots.connector.disconnected'
  | 'bots.connector.checking'
  | 'bots.connector.connecting'
  | 'bots.connector.unavailable'
  | 'bots.connector.unknown'
  | 'bots.configure'
  | 'bots.fold'
  | 'bots.save'
  | 'bots.saved'
  | 'bots.start'
  | 'bots.started'
  | 'bots.stop'
  | 'bots.stopped'
  | 'bots.test'
  | 'bots.tested'
  | 'bots.missing'
  | 'bots.console'
  | 'bots.callback'
  | 'bots.callback.hint'
  | 'bots.field.stored'
  | 'bots.field.placeholder'
  | 'bots.role.default'
  | 'bots.role.code'
  | 'bots.role.bound'
  | 'bots.role.unbound'
  | 'bots.role.remove'
  | 'bots.role.add'
  | 'bots.role.persona'
  | 'wizard.title'
  | 'wizard.close'
  | 'wizard.menu'
  | 'wizard.open'
  | 'wizard.back'
  | 'wizard.next'
  | 'wizard.done'
  | 'wizard.failed'
  | 'wizard.step.session'
  | 'wizard.step.channel'
  | 'wizard.step.role'
  | 'wizard.step.details'
  | 'wizard.session.hint'
  | 'wizard.session.empty'
  | 'wizard.session.missing'
  | 'wizard.session.bound'
  | 'wizard.none'
  | 'wizard.role.missing'
  | 'wizard.role.new'
  | 'wizard.patrol'
  | 'wizard.patrol.prompt'
  | 'wizard.patrol.daily'
  | 'wizard.patrol.hourly'
  | 'wizard.patrol.cron'
  | 'status.off'
  | 'status.starting'
  | 'status.online'
  | 'status.error'
  | 'channel.telegram'
  | 'channel.discord'
  | 'channel.slack'
  | 'channel.feishu'
  | 'channel.dingtalk'
  | 'channel.qq'
  | 'channel.wecom'
  | 'channel.wechat'
  | 'channel.whatsapp'
  | 'field.botToken'
  | 'field.appToken'
  | 'field.appId'
  | 'field.appSecret'
  | 'field.clientSecret'
  | 'field.token'
  | 'field.encodingAesKey'
  | 'field.accessToken'
  | 'field.phoneNumberId'
  | 'field.verifyToken'
  | 'hint.telegram'
  | 'hint.discord'
  | 'hint.slack'
  | 'hint.feishu'
  | 'hint.dingtalk'
  | 'hint.qq'
  | 'hint.wecom'
  | 'hint.wechat'
  | 'hint.whatsapp'
  | 'push.title'
  | 'push.state.on'
  | 'push.state.off'
  | 'push.subscriptions'
  | 'push.subscribe'
  | 'push.subscribed'
  | 'push.denied'
  | 'push.unsupported'
  | 'push.test'
  | 'push.test.ok'
  | 'push.test.none'
  | 'push.bark.on'
  | 'push.bark.off'
  | 'pwa.title'
  | 'pwa.hint'
  | 'card.approval'
  | 'card.question'
  | 'card.error'
  | 'card.dismiss'

/** English copy. */
export const en: Record<PocketLocaleKey, string> = {
  nav: 'Pocket',
  'phone.title': 'Phone access',
  'phone.ready': 'Your phone can open this now',
  'phone.blocked.loopback': 'Your phone cannot reach this yet: the server listens on this machine only',
  'phone.blocked.noTailscale': 'No route off this machine: the server listens on loopback and Tailscale was not found',
  'phone.blocked.notServing': 'One step left: proxy this port to your tailnet',
  'phone.blocked.untrusted': 'One step left: let the server trust this address',
  'phone.copy': 'Copy link',
  'phone.copied': 'Copied',
  'phone.qr.unavailable': 'No link to encode yet — resolve the blockers below first',
  'phone.qr.credential': 'The code opens the access request page, not the workspace. Approve the phone in this panel before it can sign in.',
  'phone.pairing': 'Bot pairing code',
  'phone.pairing.rotate': 'New code',
  'phone.pairing.hint': 'Send /start <code> from your chat to bind that role to you.',
  'access.pending': 'A phone is asking for access',
  'access.from': 'From {ip}',
  'access.unknown': 'an unknown address',
  'access.minutes': '{n} min left',
  'access.allow': 'Allow',
  'access.deny': 'Deny',
  'login.mode': 'Sign-in method',
  'login.mode.qr': 'QR login',
  'login.mode.pairing': 'Pairing code',
  'login.qr.hint': 'Scan to sign in directly. Valid for {n} min and one use.',
  'login.qr.loading': 'Generating…',
  'login.qr.expired': 'The code expired. Refresh it to scan again.',
  'login.qr.invalid': 'The host answered with an unrecognized ticket; refresh and try again.',
  'login.qr.empty': 'No code to show. Refresh to generate one.',
  'login.qr.refresh': 'Refresh code',
  'phone.steps': 'Still needed',
  'step.bind': 'Bind the server to the local-network address',
  'step.bind.hint': 'Bind the running server to this address — the button above does it live, no restart — then open the link again.',
  'phone.bind.action': 'Bind now',
  'phone.bind.working': 'Binding…',
  'phone.bind.done': 'The local-network address is bound; the link is live.',
  'step.serve': 'Proxy the port to Tailscale',
  'step.run': 'Run the named tunnel',
  'step.quick': 'Or start a quick test tunnel (random hostname)',
  'step.trust': 'Trust this address',
  'step.trust.hint': 'Add it to the profile cordis.patch.yml, then restart the app.',
  'step.trust.cli': 'Starting the server from the command line instead? Pass this flag:',
  'remote.provider': 'Route',
  'remote.provider.lan': 'Local network',
  'remote.provider.tailscale': 'Tailscale',
  'remote.provider.tunnel': 'Cloudflare tunnel',
  'tunnel.label': 'Public hostname',
  'tunnel.placeholder': 'https://prism.example.com',
  'tunnel.save': 'Save hostname',
  'tunnel.saved': 'Saved',
  'tunnel.installed': 'cloudflared is installed',
  'tunnel.missing': 'cloudflared was not found on PATH',
  'tunnel.hint': 'A named tunnel keeps this hostname stable; add it to the trust list so the server accepts it.',
  'phone.blocked.notBound': 'The server listens on loopback only: restart it bound to the local-network address',
  'phone.blocked.noLan': 'No local-network address was found on this machine',
  'phone.blocked.noTunnelUrl': 'No tunnel hostname yet: enter the https address your tunnel serves',
  'bots.title': 'Bot channels',
  'bots.intro': 'Connect a chat bot on any channel below; messages you send the bot drive this workspace, replies come back to the chat, and pending approvals or questions reach you as numbered choices. The channels marked as upstream connectors are connected on the Plugins page instead.',
  'bots.tag.callback': 'callback',
  'bots.connector.tag': 'upstream connector',
  'bots.connector.connected': 'Connected',
  'bots.connector.disconnected': 'Not connected',
  'bots.connector.checking': 'Checking',
  'bots.connector.connecting': 'Connecting',
  'bots.connector.unavailable': 'Unavailable',
  'bots.connector.unknown': 'Unknown',
  'bots.configure': 'Configure',
  'bots.fold': 'Collapse',
  'bots.save': 'Save',
  'bots.saved': 'Saved',
  'bots.start': 'Start',
  'bots.started': 'Started',
  'bots.stop': 'Stop',
  'bots.stopped': 'Stopped',
  'bots.test': 'Test',
  'bots.tested': 'Credentials verified',
  'bots.missing': 'Fill every field, or keep the stored ones empty.',
  'bots.console': 'Open the console',
  'bots.callback': 'Callback URL to register on the platform',
  'bots.callback.hint': 'The address must be reachable from the public internet — expose it with Tailscale Funnel or your own reverse proxy.',
  'bots.field.stored': 'stored',
  'bots.field.placeholder': 'Keep empty to keep the stored value',
  'bots.role.default': 'Default role',
  'bots.role.code': 'Claim code',
  'bots.role.bound': 'Bound session: {id}',
  'bots.role.unbound': 'Not claimed yet',
  'bots.role.remove': 'Remove role',
  'bots.role.add': 'Add role',
  'bots.role.persona': 'Persona — how this role behaves in its bound session',
  'wizard.title': 'Connect a Pocket bot',
  'wizard.close': 'Close',
  'wizard.menu': 'Connect a Pocket bot',
  'wizard.open': 'Connect a session',
  'wizard.back': 'Back',
  'wizard.next': 'Next',
  'wizard.done': 'Connect',
  'wizard.failed': 'The binding failed — try again.',
  'wizard.step.session': 'Step 1 · Pick a session',
  'wizard.step.channel': 'Step 2 · Pick a channel',
  'wizard.step.role': 'Step 3 · Pick a role',
  'wizard.step.details': 'Step 4 · Persona and patrol',
  'wizard.session.hint': 'The session chats through the role\'s bot on the channel you pick next.',
  'wizard.session.empty': 'No sessions to pick from yet.',
  'wizard.session.missing': 'Pick a session first.',
  'wizard.session.bound': 'Bound session: {id}',
  'wizard.none': 'No channel is ready yet — save credentials and start one in a card below.',
  'wizard.role.missing': 'Pick or create a role first.',
  'wizard.role.new': 'Create a new role',
  'wizard.patrol': 'Also create a patrol task',
  'wizard.patrol.prompt': 'Patrol prompt — what to check each time',
  'wizard.patrol.daily': 'Daily',
  'wizard.patrol.hourly': 'Hourly',
  'wizard.patrol.cron': 'Cron',
  'status.off': 'Off',
  'status.starting': 'Connecting',
  'status.online': 'Online',
  'status.error': 'Error',
  'channel.telegram': 'Telegram',
  'channel.discord': 'Discord',
  'channel.slack': 'Slack',
  'channel.feishu': 'Feishu',
  'channel.dingtalk': 'DingTalk',
  'channel.qq': 'QQ',
  'channel.wecom': 'WeCom',
  'channel.wechat': 'WeChat',
  'channel.whatsapp': 'WhatsApp',
  'field.botToken': 'Bot token',
  'field.appToken': 'App-level token',
  'field.appId': 'App ID',
  'field.appSecret': 'App secret',
  'field.clientSecret': 'Client secret',
  'field.token': 'Callback token',
  'field.encodingAesKey': 'Encoding AES key',
  'field.accessToken': 'Access token',
  'field.phoneNumberId': 'Phone number ID',
  'field.verifyToken': 'Verify token',
  'hint.telegram': 'Create a bot with @BotFather and paste the token it returns.',
  'hint.discord': 'Create an application in the Developer Portal, enable the Message Content intent, and paste the bot token.',
  'hint.slack': 'Create a Slack app with Socket Mode and the Messages event enabled; paste the bot token (xoxb-) and the app-level token (xapp-).',
  'hint.feishu': 'This channel is implemented by the upstream connector around lark-cli: connect the account on the Plugins page. Pocket no longer delivers this channel\'s messages into a session.',
  'hint.dingtalk': 'This channel is implemented by the upstream connector around dws: connect the account on the Plugins page. Pocket no longer delivers this channel\'s messages into a session.',
  'hint.qq': 'Create a bot on q.qq.com, set up the sandbox, and paste the AppID and AppSecret.',
  'hint.wecom': 'This channel is implemented by the upstream connector around wecom-cli: connect the account on the Plugins page. Pocket no longer delivers this channel\'s messages into a session.',
  'hint.wechat': 'Use an Official Account (or the sandbox test account) in encrypted mode with the callback URL below, and fill every field.',
  'hint.whatsapp': 'Create a Meta app with WhatsApp Cloud API, register the webhook below, and fill every field.',
  'push.title': 'Notifications',
  'push.state.on': 'Enabled',
  'push.state.off': 'Disabled',
  'push.subscriptions': '{n} subscribed device(s)',
  'push.subscribe': 'Enable on this device',
  'push.subscribed': 'This device is subscribed',
  'push.denied': 'Notifications are blocked in this browser',
  'push.unsupported': 'This browser does not support web push',
  'push.test': 'Send test notification',
  'push.test.ok': 'Delivered to {n} target(s)',
  'push.test.none': 'Nothing to deliver to yet',
  'push.bark.on': 'Bark relay configured',
  'push.bark.off': 'Bark relay not configured',
  'pwa.title': 'Install to home screen',
  'pwa.hint': 'Use your browser menu: "Add to Home Screen" installs the app.',
  'card.approval': 'Approval needed',
  'card.question': 'Prism asked a question',
  'card.error': 'Run failed',
  'card.dismiss': 'Dismiss',
}

/** Chinese copy. */
export const zh: Record<PocketLocaleKey, string> = {
  nav: '口袋',
  'phone.title': '手机访问',
  'phone.ready': '手机现在可以打开',
  'phone.blocked.loopback': '手机还连不上：服务只监听本机',
  'phone.blocked.noTailscale': '手机还连不上：服务只监听本机，也没检测到 Tailscale',
  'phone.blocked.notServing': '还差一步：把这个端口代理到 Tailscale',
  'phone.blocked.untrusted': '还差一步：让服务信任这个地址',
  'phone.copy': '复制链接',
  'phone.copied': '已复制',
  'phone.qr.unavailable': '还没有可编码的链接——先解决下面的阻塞步骤',
  'phone.qr.credential': '二维码打开的是接入申请页，不含登录链接——要在这里点「允许」，手机才能进入。',
  'phone.pairing': 'Bot 配对码',
  'phone.pairing.rotate': '换一个',
  'phone.pairing.hint': '在你的聊天里发送 /start <配对码>，即可把该角色绑定到你。',
  'access.pending': '有手机正在申请接入',
  'access.from': '来自 {ip}',
  'access.unknown': '未知地址',
  'access.minutes': '还剩 {n} 分钟',
  'access.allow': '允许',
  'access.deny': '拒绝',
  'login.mode': '登录方式',
  'login.mode.qr': '扫码登录',
  'login.mode.pairing': '配对码登录',
  'login.qr.hint': '扫码即可直接登录，{n} 分钟内有效，只能使用一次。',
  'login.qr.loading': '正在生成…',
  'login.qr.expired': '二维码已过期，刷新后可再次扫码。',
  'login.qr.invalid': '主机返回了无法识别的票据，请刷新重试。',
  'login.qr.empty': '暂无可显示的二维码，点刷新重新生成。',
  'login.qr.refresh': '刷新二维码',
  'phone.steps': '还需要做到',
  'step.bind': '把服务绑定到局域网地址',
  'step.bind.hint': '把运行中的服务绑定到该地址——上方按钮可直接完成、无需重启——然后重新打开链接。',
  'phone.bind.action': '立即绑定',
  'phone.bind.working': '绑定中……',
  'phone.bind.done': '局域网地址已绑定，链接已生效。',
  'step.serve': '把这个端口代理到 Tailscale',
  'step.run': '运行命名隧道',
  'step.quick': '或先起一个临时测试隧道（域名随机）',
  'step.trust': '信任这个地址',
  'step.trust.hint': '写进 profile 的 cordis.patch.yml 后重启应用。',
  'step.trust.cli': '如果是命令行启动的服务，改用这个参数：',
  'remote.provider': '通道',
  'remote.provider.lan': '局域网',
  'remote.provider.tailscale': 'Tailscale',
  'remote.provider.tunnel': 'Cloudflare 隧道',
  'tunnel.label': '公网域名',
  'tunnel.placeholder': 'https://prism.example.com',
  'tunnel.save': '保存域名',
  'tunnel.saved': '已保存',
  'tunnel.installed': '已检测到 cloudflared',
  'tunnel.missing': 'PATH 上没找到 cloudflared',
  'tunnel.hint': '命名隧道才能让这个域名稳定；把它加进可信列表，服务才会接受。',
  'phone.blocked.notBound': '服务只监听本机：需要绑定到局域网地址再启动',
  'phone.blocked.noLan': '这台机器上没有找到局域网地址',
  'phone.blocked.noTunnelUrl': '还没有隧道域名：填入隧道对外提供的 https 地址',
  'bots.title': 'Bot 渠道',
  'bots.intro': '在下面的任一渠道接入聊天机器人：你在聊天里发的消息会驱动这个工作区，回复直接回到聊天，待处理的审批和提问会以编号选项送达。标注为「上游 connector」的渠道改为在 Plugins 页连接。',
  'bots.tag.callback': '回调',
  'bots.connector.tag': '上游 connector',
  'bots.connector.connected': '已连接',
  'bots.connector.disconnected': '未连接',
  'bots.connector.checking': '检查中',
  'bots.connector.connecting': '连接中',
  'bots.connector.unavailable': '不可用',
  'bots.connector.unknown': '未知',
  'bots.configure': '配置',
  'bots.fold': '收起',
  'bots.save': '保存',
  'bots.saved': '已保存',
  'bots.start': '启动',
  'bots.started': '已启动',
  'bots.stop': '停止',
  'bots.stopped': '已停止',
  'bots.test': '测试',
  'bots.tested': '凭据验证通过',
  'bots.missing': '每一项都要填写；已保存的项留空即保持原值。',
  'bots.console': '打开控制台',
  'bots.callback': '需在平台登记的回调地址',
  'bots.callback.hint': '该地址必须能被公网访问——用 Tailscale Funnel 或你自己的反向代理暴露。',
  'bots.field.stored': '已保存',
  'bots.field.placeholder': '留空保持已保存的值',
  'bots.role.default': '默认角色',
  'bots.role.code': '认领码',
  'bots.role.bound': '绑定会话:{id}',
  'bots.role.unbound': '尚未认领',
  'bots.role.remove': '删除角色',
  'bots.role.add': '新建角色',
  'bots.role.persona': '人设——该角色在绑定会话中的行为设定',
  'wizard.title': '接入口袋 Bot',
  'wizard.close': '关闭',
  'wizard.menu': '接入口袋 Bot',
  'wizard.open': '接入会话',
  'wizard.back': '上一步',
  'wizard.next': '下一步',
  'wizard.done': '完成接入',
  'wizard.failed': '绑定失败——请重试。',
  'wizard.step.session': '第 1 步 · 选择会话',
  'wizard.step.channel': '第 2 步 · 选择通道',
  'wizard.step.role': '第 3 步 · 选择角色',
  'wizard.step.details': '第 4 步 · 人设与巡检',
  'wizard.session.hint': '该会话将通过你下一步所选通道上的角色 bot 收发消息。',
  'wizard.session.empty': '还没有可选的会话。',
  'wizard.session.missing': '请先选择会话。',
  'wizard.session.bound': '绑定会话:{id}',
  'wizard.none': '还没有就绪的通道——先在下方卡片保存凭据并启动。',
  'wizard.role.missing': '请选择或新建角色。',
  'wizard.role.new': '新建角色',
  'wizard.patrol': '同时创建定时巡检',
  'wizard.patrol.prompt': '巡检提示词——每次检查什么',
  'wizard.patrol.daily': '每天',
  'wizard.patrol.hourly': '每小时',
  'wizard.patrol.cron': 'Cron 表达式',
  'status.off': '未连接',
  'status.starting': '连接中',
  'status.online': '在线',
  'status.error': '出错',
  'channel.telegram': 'Telegram',
  'channel.discord': 'Discord',
  'channel.slack': 'Slack',
  'channel.feishu': '飞书',
  'channel.dingtalk': '钉钉',
  'channel.qq': 'QQ',
  'channel.wecom': '企业微信',
  'channel.wechat': '微信',
  'channel.whatsapp': 'WhatsApp',
  'field.botToken': 'Bot Token',
  'field.appToken': 'App-Level Token',
  'field.appId': 'App ID',
  'field.appSecret': 'App Secret',
  'field.clientSecret': 'Client Secret',
  'field.token': '回调 Token',
  'field.encodingAesKey': 'EncodingAESKey',
  'field.accessToken': 'Access Token',
  'field.phoneNumberId': '电话号码 ID',
  'field.verifyToken': 'Verify Token',
  'hint.telegram': '在 @BotFather 创建机器人，把它返回的 token 粘贴到下面。',
  'hint.discord': '在 Developer Portal 创建应用，开启 Message Content Intent，把 Bot Token 粘贴到下面。',
  'hint.slack': '创建 Slack 应用：启用 Socket Mode 与 Messages 事件，粘贴 Bot Token（xoxb-）与 App-Level Token（xapp-）。',
  'hint.feishu': '此通道由上游基于 lark-cli 的 connector 实现：到 Plugins 页连接账号。口袋不再把这个通道的消息投递到会话。',
  'hint.dingtalk': '此通道由上游基于 dws 的 connector 实现：到 Plugins 页连接账号。口袋不再把这个通道的消息投递到会话。',
  'hint.qq': '在 q.qq.com 创建机器人，配置沙箱环境，粘贴 AppID 与 AppSecret。',
  'hint.wecom': '此通道由上游基于 wecom-cli 的 connector 实现：到 Plugins 页连接账号。口袋不再把这个通道的消息投递到会话。',
  'hint.wechat': '使用公众号（或测试号），消息加密设为安全模式，用下面的地址配置服务器，并填齐全部字段。',
  'hint.whatsapp': '在 Meta 开发者平台创建应用并接入 WhatsApp Cloud API，用下面的地址配置 Webhook，并填齐全部字段。',
  'push.title': '通知',
  'push.state.on': '已启用',
  'push.state.off': '未启用',
  'push.subscriptions': '已订阅 {n} 台设备',
  'push.subscribe': '在本设备启用',
  'push.subscribed': '本设备已订阅',
  'push.denied': '此浏览器已阻止通知',
  'push.unsupported': '此浏览器不支持 Web Push',
  'push.test': '发送测试通知',
  'push.test.ok': '已送达 {n} 个目标',
  'push.test.none': '还没有可投递的目标',
  'push.bark.on': '已配置 Bark 通道',
  'push.bark.off': '未配置 Bark 通道',
  'pwa.title': '安装到主屏幕',
  'pwa.hint': '在浏览器菜单选择「添加到主屏幕」即可安装。',
  'card.approval': '需要批准',
  'card.question': 'Prism 提问',
  'card.error': '运行失败',
  'card.dismiss': '知道了',
}
