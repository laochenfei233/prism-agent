---
feature: pocket-dual-login
status: delivered
updated: 2026-12-19
branch: feat/pocket-dual-login
worktree: .worktrees/pocket-dual-login
commits: cdcf16517d..b344f30352
---

# 口袋插件：扫码登录与配对码登录并存

[English](pocket-dual-login.md) | 中文

## Report

**What was built** — 同一分支上的两项改动。其一，桌面运行时打包不再改写浏览器会话 cookie：`apps/desktop/scripts/bundle-runtime.mjs` 删除了 `patchDesktopBrowserAuth`（2026-10-02 为代理之前的跨站 iframe 加的无条件 `SameSite=None; Secure` 改写；回环代理自 2026-11-16 起自己附加会话），并新增 `assertBrowserAuthStorable`，暂存的 token 库一旦再带该字面量就让打包失败；`smoke:auth-cookie` 双向驱动该断言，包含真实的工作区构建。明文 HTTP 局域网上的手机无法存下 `Secure` cookie，所以配对总是停在登录页。其二，Pocket 页提供两种登录方式：扫码登录（默认）显示由 `POST /api/pocket/qr` 按需铸造的一次性登录 URL（`{ url, expiresInMs: 120000 }`；地址带 blocker 或没有提供方时 `409`；状态读取从不铸造），带有效期说明、刷新按钮与过期状态；配对码登录保留 `/pocket-pair` 二维码与所有者批准卡，批准卡在两种模式下都显示。

**Verification** — `plugins/prism-pocket` 下 `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts`：36 文件 / 303 用例通过（基线 33/290；新增 `tests/qr-login.spec.ts` 5、`tests/client/login-mode.spec.ts` 6、`tests/client/locales.spec.ts` 2）；blocker 用例对旧条件失败、对修复通过。插件 tsdown 双 face 构建通过。插件 `tsc -p tsconfig.json --noEmit` 为既有基线红（`pocket-plugin-tsc-stale-paths`：基线 master 上同样 17 个错误，同步后 `paths` 失效）；扩展 `tsconfig.base.json` 并为 `ui-slots`/`ui-primitives` 指向构建声明的临时配置在 `plugins/prism-pocket` 内报 0 个错误（用后删除）。`node apps/desktop/scripts/smoke-auth-cookie.mjs` 与 `smoke-bridge.mjs` 通过；断言拒绝装机运行时那份被改写的库并接受工作区构建。worktree 内 `build:artifacts` 8/8 门禁通过。`verify-md-wrap`、`verify-md-links`、`verify-concrete-terms`、`verify-export-jsdoc`、`verify-translation-pairing` 通过；`verify-no-unknown-casts`、`verify-empty-catch`、`verify-client-ui-i18n` 为既有基线红，输出中没有本次改动的文件。pre-commit 的 lefthook 在此 msys 上崩溃（`NtCreateDirectoryObject 0xC0000022`），故每次 `--no-verify` 提交前手工跑过 staged 检查。评审：一轮修复（1 个 critical：被阻塞的目标仍会铸造票据；另含非关键项），之后独立复核给出 APPROVE。

**Journey log** — 2026-11-21 对手机登录失败的诊断（「装机运行时是陈旧的上游构建」）是错的：改写来自桌面打包脚本，每次打包都发生，所以手工补丁与重装都撑不久。删除改写是安全的，因为 `launch_exchange` 只取第一个 `;` 前的 `name=value`，cookie 由代理注入。第一版 `POST /api/pocket/qr` 只检查 target 不看 blocker；现在要求没有 blocker。票据按铸造时的地址与模式绑定 key，切换时不会闪出旧地址的二维码。

## [S1] Problem

打包出来的桌面版里，手机走明文 HTTP 的局域网通道永远登录不上。每次打包都会在 `apps/desktop/scripts/bundle-runtime.mjs` 里把 token 插件的浏览器会话 cookie 属性（`patchDesktopBrowserAuth`，2026-10-02 加入）从 `SameSite=Strict` 改写成无条件的 `SameSite=None; Secure`，为的是让桌面壳的跨站 iframe 能存下这个 cookie。自 2026-11-16 起，窗口改由桌面壳的回环代理鉴权，会话由代理自己附加，这个改写再没有使用者。浏览器拒收 `http://<局域网地址>:<端口>` 上的 `Secure` cookie：token 交换回 `303` 并带上 cookie，手机把它丢掉，落回登录页。已在装机的 0.3.0-rc.2 运行时上复现：配对申请、所有者批准、签发链接全部成功，随后明文 HTTP 上收到 `Set-Cookie: …; HttpOnly; SameSite=None; Secure`。

Pocket 页只提供配对码登录。二维码编码的是 `/pocket-pair`，所以每次扫码都停在「等待在电脑上批准」，直到所有者打开 Pocket 页并在五分钟内允许该接入码。[pocket-device-pairing](pocket-device-pairing.zh.md) 之前那套扫码即登录已经不在了。

## [S2] Design

### S2.1 cookie 属性以工作区构建为准

删除 `patchDesktopBrowserAuth` 及其调用。桌面壳的 `launch_exchange` 只读取 `Set-Cookie` 第一个 `;` 之前的 `name=value`，窗口不依赖这些属性。工作区源码保持原样：`SameSite=Strict`，仅当监听器提供 TLS 时加 `Secure`。

### S2.2 打包脚本遇到被改写的 cookie 即失败

`bundle-runtime.mjs` 里的 `assertBrowserAuthStorable(entry)` 在闭包修补步骤之后运行，当暂存的 token 库包含无条件的 `Secure` 会话 cookie 模板（字面量 `SameSite=None; Secure\``）时抛错。该函数导出，冒烟测试同时覆盖「接受工作区构建」与「拒绝改写结果」。

### S2.3 扫码登录票据

`POST /api/pocket/qr` 与其他所有者路由一样注册在带鉴权的 `/api` 通道上，应答 `{ url, expiresInMs }`。URL 由 `connection.tokenLogin.mintOneTimeLoginUrl(target, 120_000)` 生成：与批准配对后签发的是同一种一次性 URL，由一次 `?token=` 交换消耗。地址解析从 `statusOf` 移到 `accessOf(runtime)`，于是票据无需事先读过状态，就指向页面正在展示的地址。没有可达地址或没有 token 提供方时，该路由应答 `409 { error }`。状态读取不铸造任何票据：页面每八秒轮询一次，而一次性令牌池只有 64 个。

### S2.4 双模式 Pocket 页

二维码上方放一个登录模式切换，复用通道选择那一行的按下态按钮样式。

- **扫码登录**（默认）：进入该模式时（打开页面、切换模式、更换通道或隧道地址）发一次请求，把返回的 URL 渲染成二维码。说明文字标注有效期；刷新按钮再铸造一张票据；一旦 `Date.now()` 越过票据的过期时刻，二维码被替换为已过期提示，判定搭既有的八秒状态轮询重新渲染。铸造失败时在刷新按钮旁显示错误文字。
- **配对码登录**：二维码照旧编码 `accessUrl`（`/pocket-pair`），提示文字说明请求要在下方批准。

待批准请求卡在两种模式下都渲染：页面显示另一种模式时也可能有请求到达。

### S2.5 两种模式为何可以并存

[pocket-device-pairing](pocket-device-pairing.zh.md) 把令牌从二维码里拿掉，是因为被看到的二维码在进程重启前都能登录。扫码登录票据一次性、120 秒后过期，与批准配对签发的凭证相同，所以二维码的照片或投屏在一次兑换或两分钟后就失效。配对码留给「二维码本身不该放任何人进来」的场景：所有者先比对接入码再允许。可复用的复制链接仍作为手动兜底保留。

### S2.6 测试与文档

打包冒烟用工作区构建和改写后的字面量分别驱动该断言。宿主测试覆盖票据路由（目标地址、URL 各不相同、`409`、状态读取不铸造）。客户端纯逻辑测试覆盖票据收窄，以及按模式与过期时间决定二维码目标。Pocket README 中英两份记录这两种模式；`qr.ts` 的模块注释仍在描述配对之前的设计，一并更新。

## [S3] Scope

- In scope：`apps/desktop/scripts/bundle-runtime.mjs` 及其冒烟测试；`plugins/prism-pocket`（票据路由、类型、客户端、文案、测试、README 中英）。
- Out of scope：重新构建或重装桌面应用（作为部署步骤告知所有者）；token 包的 cookie 逻辑；上游 `remote-connection` 包；明文 HTTP 上的 PWA 安装；按设备吊销已签发的 cookie；可配置的票据有效期。

## Tasks

- [x] T1: 删除打包脚本的 cookie 改写；加入失败即报的断言及其冒烟测试 (depends: none)
- [x] T2: `POST /api/pocket/qr`、`accessOf` 提取、类型、宿主测试 (depends: none)
- [x] T3: 客户端登录模式切换、票据生命周期、文案、纯逻辑测试 (depends: T2)
- [x] T4: Pocket README 中英及其配对记录；`qr.ts` 注释 (depends: T3)

## [S4] Acceptance

- [x] 暂存的桌面运行时保持工作区的 token 库不变，且该库含有 `SameSite=None; Secure` 时打包脚本抛错。
- [x] `POST /api/pocket/qr` 应答 `{ url, expiresInMs: 120000 }`，URL 指向状态里展示的地址；两次调用得到两个 URL；没有可达地址时应答 `409`；`GET /api/pocket/remote` 不铸造一次性令牌。
- [x] 扫码登录模式显示票据二维码、有效期说明和刷新按钮；过期后不再显示二维码；配对码模式显示配对页二维码；更换通道后为新地址铸造票据。
- [x] Pocket 测试、经修正的根路径映射下的严格类型检查（插件自带 tsconfig 路径为既有基线红，`pocket-plugin-tsc-stale-paths`）、两个 tsdown face、翻译配对与 markdown 门禁全部通过。
