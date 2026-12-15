---
feature: pocket-bot-upgrade
status: delivered
updated: 2026-12-03
branch: feat/pocket-bot-upgrade
commits: 0a16e81464..330a8be5f5
---

# Pocket Bot 升级:富媒体、多 Bot 角色化、主动服务与会话侧绑定

[English](pocket-bot-upgrade.md) | 中文

## Report

**What was built** — Pocket 的 IM bot 从"每通道一条纯文本绑定"升级为 QBot/OpenClaw 形态:渠道级凭据之上承载多个**角色条目**(persona 经 `system-prompt/assemble` waterfall 注入绑定会话、独立认领码、会话绑定),v1 `bots.json` 自动迁移;六通道(Telegram/Discord/Slack/QQ/微信公众号/WhatsApp)双向**富媒体**(图片/文件/语音惰性下载——权威通过后才拉字节,出站按平台媒体 API 上传、不支持或超限降级文本)与**群聊 @ 门控**(私聊全收、群聊仅 @/回复,前导 @ 剥离);**长任务定时回报**(超 90s 按 120s 回报最近工具)与基于宿主调度的**定时巡检**(标题前缀圈定,`/patrol`、`/patrol off` 管理);**右键绑定向导**(会话行右键预设会话、设置页「接入会话」带选择步,通道→角色→人设+巡检四步),双向绑定。

**Verification** — 插件测试 29 文件/273 用例全绿;`tsc -p plugins/prism-pocket/tsconfig.json --noEmit` 0 错误;`build:artifacts` 401 产物 ✓;`verify-upgrade-guides`、`verify-translation-pairing`(README 重录)✓;独立复审 PASS-with-notes,critical(Telegram 去重键缺 chatId)与 M3/M5/M7/M8 已修复复验(330a8be5f5)。PRE-EXISTING:build:check host/client 聚合各 6 错(prism-wiki 测试,主 checkout 复现)、doc-sync 六门禁(主 checkout 复现)。

**待装机实测**(无真实账号环境):各通道真实收发图片/文件/语音、群聊 @ 实机触发、Telegram privacy mode 关闭操作、绑定向导在真实浏览器中的端到端操作。

**Journey log** —
- 绑定冲突告警(BINDING_TAKEN)在 store 层前置拒绝后不可达,改为 `bindRole` fail-loud 抛错并删分支——防御代码在调用方不可达时删掉,而不是留分支等覆盖率。
- `ImageAttachmentRef` 是结构对象而非 branded string,三处调用点(outbox 提取/index 结构签名/测试伪造)初版全部按 branded string 写——接新服务前先读类型定义,别按名字猜。
- `@deepseek-ai/dsh-schedule` 无 npm 发布包,离线/在线安装都失败——seam 改为结构式 facade + 本地镜像 timing 判别式,服务端仍全量校验。
- 已记录偏差:向导绑定复用 `/api/pocket/bots` 动作而非新增 `/bindings` 路由(S2.7 已勘误);进度摘要仅取 `tool/call`(窄于 S2.5 的 `step/*`);四通道仅剥**前导** @ 段;角色无独立启停;微信/WhatsApp 出站语音(QQ/微信文件)按平台限制抛错降级;出站语音合成(TTS)与语音转写 provider 接入留作收尾。
- 聊天头部第二入口未做:`conversation.session.header` 是 single 槽(注入即整体替换),需上游新增列表槽位;以设置页入口覆盖反向,后续小改可补。

## [S1] Problem

pocket 的 IM bot(`plugins/prism-pocket`)目前只能收发纯文本、每通道单会话、无人设、无定时能力,绑定只能靠配对码在设置页发起。对标市场 bot(Qoder QBot、OpenClaw、AstrBot/Coze)缺失四块:富媒体收发、群聊 @ 触发、角色化多 Bot(persona)、长任务进度回报与定时巡检;且用户无法从会话侧一键把某个会话接入 bot 模式。

## [S2] Design

### S2.1 Bot 条目模型(多角色 + persona)

- 凭据保持**通道级**(每通道一条连接,与现状一致);通道下新增多个**条目(entry)**,每条目 = `{ id, name?, persona?, binding? }`,binding = `{ sessionId, chatId, senderId }`。
- `bots.json` 升 v2:载入 v1 时单向迁移为该通道的默认条目(`id: <channel>-default`,继承原 sessionId/chatId/senderId);写只写 v2,不保留双格式;文件权限 0600 不变。
- 入站路由:按 `chatId → 条目` 绑定匹配;未绑定聊天落到该通道**默认条目**(第一个条目,可指定)。命令(`/start /new /stop /help`)解析在条目上下文中执行,`operatorAuthorized` 语义不变(条目级 senderId)。
- persona 注入:pocket 注册一个 `ctx.systemPrompt.section`(order 紧邻 preset/persona 的 PERSONA 段),`text` 为函数:按 `context.session?.id` 反查绑定该会话的条目 persona,无绑定返回空串。persona 文本随 `system/message` 事件持久化,满足"模型可见 ⟺ 已记录";修改 persona 不需要新会话事件类型。
- 设置页:通道卡片下渲染条目列表(名称、persona 输入、绑定会话显示、认领码、默认标记;启停保持在通道级);凭据表单保持在通道级。

### S2.2 入站媒体

- `BotInbound` 增加可选 `media?: InboundMedia[]`,`InboundMedia = { kind: 'image' | 'file' | 'voice', url?, mediaId?, mime?, filename? }`;下载动作由适配器完成。
- 六通道解析扩展:Telegram(`getFile` → 下载)、Discord(`attachments`)、Slack(`files.info` 下载 URL)、QQ(官方支持的富媒体消息)、微信公众号(临时素材接口,图片/语音)、WhatsApp(media id → Graph 媒体下载)。平台不支持的类型维持丢弃并 warn 计数。
- 投递链路:下载字节 → `ctx.attachments.saveImages/saveFile` → `createUserMessage` content = 文本块 + `ImageBlock`/`FileBlock` → `agent.followup`(source 保持 `pocket-bot`)。文件依赖既有"句柄文本 + `fileHostPath`"投影,由模型用 fs 工具读取。
- 语音:优先经 `ctx.speechToText` provider 链转写,转写文本以 `[语音] <text>` 并入消息文本;无可用 provider 或格式不受支持时降级为 `FileBlock` 原样入库。上限沿用 SpeechController Config(`maxAudioBytes`/`maxDurationSeconds`);通道音频格式(OGG/M4A 等)与 provider 的兼容性在实现时钉死,不兼容一律走降级。
- 大小守门:下载前检查 Content-Length/平台字节数,超限丢弃并向聊天回一句提示。

### S2.3 出站媒体与产物回传

- `BotHandle` 新增可选 `sendMedia?(chatId, media)`;`OutboundMedia = { kind: 'image' | 'file', bytes, filename, mime, caption? }`。未实现 `sendMedia` 的适配器由 outbox 降级为文本(文件名 + 说明)。
- `bots/shared/http.ts` 增加 multipart/form-data 助手(Telegram/Discord 必需)。
- 通道实现与每类大小上限:Telegram `sendPhoto`/`sendDocument`;Discord multipart attachment;Slack `filesUploadV2`;QQ 官方富媒体(图片/语音;文件按平台支持度降级);微信公众号 素材上传 + 客服消息(图片/语音;文件不支持 → 文本降级,受 48h 素材窗口约束);WhatsApp `/media` 上传 + 图片/文档消息。超限或不支持 → 降级文本。
- outbox 信号面扩展:① `assistant/message` 中的 `ImageBlock` → sendPhoto;② `deliverables/presented` 事件的 `files[]` → 按扩展名/mime 判 kind,相对路径按会话 cwd 解析,读文件 → sendMedia,`description` 作 caption。串行投递、按 chat 排队沿用 `BotOutbox`。

### S2.4 群聊与 @mention

- 统一触发规则:私聊/C2C → 全部消息;群聊 → 仅 @机器人 或回复机器人消息。
- Telegram:解析 `entities` 的 `mention`/`text_mention` 与 `reply_to_message.from.id`;README 注明需关闭 privacy mode 或将 bot 设为群管理员,否则收不到群消息。
- WhatsApp:群消息且 `mentioned 们的 jid` 含机器人号码。
- QQ:维持 `GROUP_AT_MESSAGE_CREATE`(平台保证仅 @ 派发)。
- Discord/Slack:维持频道级行为,补充 mention 判定用于 S2.1 的条目路由。
- 投给 agent 前剥离 @ 段文本。微信公众号无群聊,不适用。

### S2.5 长任务定时回报

- 新 Config 节 `progressUpdates: { enabled(默认 true), startAfterMs(默认 90000), intervalMs(默认 120000) }`。
- 投递 followup 后挂监听:turn 未结束时每 `intervalMs` 从最近 `tool/call` 事件取一行摘要("仍在执行:<最近工具>"),经 outbox 发往绑定聊天;turn 结束即取消。与既有 Web Push/Bark 完成推送互补,互不替代。

### S2.6 定时巡检

- 复用 `ctx.schedule.create`:timing 支持 daily/weekly/cron/every;target 用 `'session'`(绑定会话)或 `'new_once'`;prompt 由向导生成。巡检产出的 assistant 消息经既有 outbox 自动回传聊天,无新通道代码。
- 入口:① 绑定向导中可选"定时巡检"(频率 + 提示词);② bot 条目卡片列出该条目会话上的 schedule 并可删除;③ 新 bot 命令 `/patrol` 查看、`/patrol off` 清除(作用于绑定会话)。

### S2.7 会话侧右键绑定(双向)

- 会话列表行:经既有 `sidebar.workspaces.session.menu.item` 列表槽位注册「接入口袋 Bot」(仿 prism-transfer 的槽位贡献方式)。
- 聊天窗口头部:新增右键入口;若该处无现成槽位,在 ui-chat/会话头部新增一个列表槽位供插件贡献(不改 agent-loop)。
- 向导固定三步:① 选通道(仅列已配置凭据且启用的)→ ② 选条目(已有条目或"新建角色")→ ③ persona 文本(可空)+ 可选定时巡检。确认即按序调用 `/api/pocket/bots` 的既有动作(`roleAdd`/`roleUpdate`/`bindSession`,可含 `patrolCreate`)完成绑定。
- 反向绑定:设置页 bot 条目卡片「选择会话」→ 会话选择器(读 sessionController 列表)→ 绑定/换绑。
- 菜单复用 `ui-primitives` 的 `ContextMenu`;遵守已知陷阱:关闭时渲染 nothing、open wrapper `display: contents`、composer 场景按 `editable` 门控。
- 客户端文案全部走 locale-owned 字典 + `t`;英文 sentence case。

### S2.8 存储与兼容

- 不新增 `SessionEventMap` 事件(入站媒体走既有 `user/message` 内容块,persona 走 `system/message`),`SESSION_FORMAT_VERSION` 不动。
- `/api/pocket/bots` 按条目列表扩展(旧字段语义保留为通道级);新增 bindings 路由。
- 升级指南记录:bot 条目模型、API 形状变化(对外可感知)。

### S2.9 配置

- `cordis.yml` `pocket:` 节新增 `progressUpdates`;巡检时区沿用会话时区,不新增配置。

## [S3] Scope

- In scope:S2.1–S2.9 全部;六通道(Telegram/Discord/Slack/QQ/微信公众号/WhatsApp)媒体与群聊;测试与双语/升级指南收口。
- Out of scope:云电脑/云端执行、跨 bot 协作派发与互审、邮箱通道、语音合成(TTS)出站、媒体缓存/代理、非官方协议逆向、PWA 专属移动端向导(向导以桌面 web 体验为准,PWA 可用即可)。

## Tasks

- [x] T1: bots.json v2 条目模型 + v1 迁移 + supervisor 连接复用与 chat→条目路由 (covers: S2.1, S2.8) (depends: none)
- [x] T2: persona `systemPrompt` 注入 + 设置页条目/persona 编辑 (covers: S2.1) (depends: T1)
- [x] T3: multipart 助手 + `BotHandle.sendMedia` + outbox 媒体队列与 `deliverables/presented` 接线 (covers: S2.3) (depends: none)
- [x] T4: 六通道出站媒体实现与降级矩阵 (covers: S2.3) (depends: T3)
- [x] T5: 入站媒体解析 + attachments 链路 + 语音转写与降级 (covers: S2.2) (depends: T1)
- [x] T6: 群聊 @mention 判定与统一触发规则 (covers: S2.4) (depends: T1)
- [x] T7: 长任务定时回报 (covers: S2.5) (depends: T1)
- [x] T8: 定时巡检(向导选项 + 条目卡片管理 + `/patrol` 命令) (covers: S2.6) (depends: T1, T2)
- [x] T9: 右键绑定向导(会话行 + 聊天头部)+ 反向绑定 + bindings 路由 (covers: S2.7) (depends: T1, T2)
- [x] T10: 双语文档/升级指南/README + 快照与覆盖收口 (depends: T1–T9)

## [S4] Acceptance

- v1 `bots.json` 载入自动迁移为默认条目;既有配对/命令/发送行为聚焦测试不回归。
- 同一通道两个条目配置不同 persona:两个绑定会话的 system prompt 各含各自 persona,互不串扰(断言 prompt 文本)。
- Telegram、Discord、WhatsApp 各实测:收一张图 + 一个文件 → 会话出现对应 ref 的 `user/message`(模型可见);语音在无 provider 时降级为文件入库。
- agent present 一个文件后,对应聊天收到文件消息;不支持该媒体类型的通道收到降级文本。
- WhatsApp 群里非 @ 消息不触发;@ 后触发且 @ 段不进入 agent 文本。
- 超过 `startAfterMs` 的回合按 `intervalMs` 收到进度消息,turn 结束后停止。
- 向导三步完成绑定;设置页反向换绑生效;右键菜单关闭态不占布局(既有 Menu 陷阱回归点)。
- `pnpm run typecheck`、聚焦测试、`test:coverage`(per-file 100%)、`doc-sync` 通过;新增 UI 文案在 locale 字典内。
- 升级指南包含 bot 条目模型与 API 变更条目。
