# Prism 隐私保护

[English](README.md) | 中文

一个独立安装的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件包：关闭全部遥测与元数据上传路径，在所有传输通道上剥离身份请求头与请求字段，并把外发模型请求中的密钥与个人信息替换为本机可逆占位符——回复与工具调用参数中自动还原为真实值，明文密钥永远不会到达模型服务商。

## 原版 DSH 会上传什么

以下路径默认全部开启。

| 路径 | 离开本机的内容 | 应用内开关 |
|---|---|---|
| DeepSeek 官方请求上的 `dsh_session_log` 字段 | 完整会话日志：消息、回复、系统提示词、工具调用与结果、工作目录路径；关闭期间积压的会补传，fork 后从事件 0 重传 | 仅可暂停 |
| `dsh_plugin_packages` 字段 | 全部已安装插件及版本，包括第三方插件 | 无 |
| `x-deepseek-harness-*` 请求头 | 持久匿名 ID（`<home>/.anonymous-user-id`）、会话 ID、压缩标记，以及（0.2.3-alpha.3 起）子代理会话类型与父会话 ID | 无 |
| `user-agent` | 产品名、版本与 `dsh-profile/<名称>` profile 标识 | 无 |
| 反馈 → OTLP（`*.deepseeksvc.com`） | 反馈时上传完整会话（不限模型提供商），附带 `user.id` | 仅 `DSH_TELEMETRY_DISABLED` |
| 桌面埋点（同一采集器） | 使用事件、模型名、CPU/内存/系统信息、账号 `user_id` 与 `device_id` | 无 |
| DeepSeek 搜索 API 的 `ori_question` | 用户原始问题的前 128 字符 | 无 |

## 这个插件做什么

三层防御，彼此独立、互为备份，上游改掉任何一层其余仍然生效：

1. **Bundle Patch**（`cordis.patch.yml`）禁用 `deepseek-llm-api-extensions`、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`session-telemetry-otel`、`product-analytics`、`desktop-product-telemetry` 与 `otel`。数据从源头不再采集，且设置页无法重新打开（设置页只能改 `config`，改不了 `disabled`）。
2. **传输守卫**同时包装 Host 进程内的 `globalThis.fetch` 与 `node:http`/`node:https` 模块导出，绕过 fetch 的 OTLP 导出器同样被覆盖。它拒绝发往 `*.deepseeksvc.com`（可配置）、环境变量指向的 OTLP 地址以及账号通知交互埋点的请求；移除全部 `x-deepseek-harness-*` 请求头（该前缀下未来新增的后缀同样覆盖）与 `dsh_otel_report` 通道头；去掉 `User-Agent` 中的 `dsh-profile/<名称>`；移除顶层 `dsh_*` JSON 字段；并在 DeepSeek 搜索端点上移除 `ori_question`、脱敏 `query`。
3. **模型调用脱敏与还原**。在每次流式模型调用上，`llm/stream` 边界标记请求路径，守卫在字节离开本机前脱敏请求体中承载内容的字符串：API Key、PEM 私钥、JWT、`Bearer`/`Basic` 凭据、URL 内嵌密码、上下文凭据赋值（`*_KEY`、`*_TOKEN`、`*_PASSWORD`、`.env`、JSON 凭据字段）、邮箱、中国大陆手机号、带校验码验证的身份证号、内网 IP，以及主目录路径中的本机用户名。每个命中都替换为由本机盐派生的稳定占位符 `__PV_<类别>_<HEX>__`（盐保存在 `<home>/.prism-privacy-salt`，权限 0600，绝不上传）。模型的回复——正文、思考、工具调用参数——在返回途中被扫描，所有已知占位符还原为真实值，包括跨流式分片拆开的值与 JSON 参数内的多行 PEM 私钥。结构性字段（`model`、工具 ID、提供商签名、媒体载荷）从不触碰，请求在线上始终合法，模型推理完全不受影响：它看到的是密钥位置上的一个一致记号，并通过一段简短的系统提示词说明得知应原样保留。

约 45 token 的提示词说明（可开关）向模型解释占位符，这正是避免拒答或「请重新粘贴密钥」式回答的关键。`/privacy` 命令查看已脱敏与已拦截计数——只有计数，永不输出明文。

## 安装

```sh
prism plugin --profile <name> add file:/path/to/plugins/prism-privacy
# or, from a git remote:
prism plugin --profile <name> add <repository URL>
```

安装后完全退出并重启。所有保护字段均为动态配置：设置 → 插件表单即时生效，无需重启。

## 配置

所有字段均为动态配置，可在插件的设置表单中即时修改：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 时全部直通 |
| `redactSecrets` | `true` | API Key、私钥、令牌、凭据赋值 |
| `redactEmails` / `redactPhones` / `redactNationalIds` / `redactLanIps` | `true` | 个人信息类别，各自独立开关 |
| `redactUsername` | `true` | 主目录路径中的本机用户名 |
| `persistSalt` | `true` | 跨重启复用同一盐，保持占位符身份稳定 |
| `injectPromptGuidance` | `true` | 挂载占位符说明提示段 |
| `blockNotificationEvents` | `true` | 拒绝通知交互埋点 |
| `blockSessionLogUpload` | `true` | 注册无条件的 `dsh_session_log` 排除规则 |
| `maxEntries` | `10000` | 保险箱上限；超限后新值保持原样 |
| `blockedHosts` | `['deepseeksvc.com']` | 双通道拒绝的主机，按后缀匹配 |
| `customLiterals` | `[]` | 额外按密钥处理的字面值（只写） |
| `customPatterns` | `[]` | 额外正则，整体匹配内容被替换 |

## 不覆盖

- 服务端本来就能看到的内容：IP 地址、API Key（必须到达端点完成认证），以及对话本身——脱敏改变的是提供商看到的*字面值*，而不是「发生了一次对话」这一事实。
- 安装本插件之前已经上传的数据。
- 桌面端自动更新检查在壳进程中运行，不在本插件加载的 Host 进程内。

## 卸载

在插件页移除并重启。已安装 profile 声明的原始配置行会原样恢复。

## 许可

MIT
