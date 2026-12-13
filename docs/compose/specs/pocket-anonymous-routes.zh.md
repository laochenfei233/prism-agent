---
feature: pocket-anonymous-routes
status: delivered
updated: 2026-12-14
branch: fix/pocket-anonymous-routes (worktree .worktrees/pocket-anonymous-routes)
commits: 78f025c99f..6f5c18c103
---

# 口袋匿名路由声明匿名认证

[English](pocket-anonymous-routes.md) | 中文

## Report

**做了什么** —— 口袋插件注册在已认证 `/api` 通道之外的每条路由现在都声明 `auth: 'anonymous'`：配对页及其 request、status、cancel 三个操作；PWA 清单、Service Worker、图标；微信和 WhatsApp 的 bot 回调。WebServer 把缺失的路由策略解析为 `required`（要求会话 cookie），所以不带 cookie 的手机在任何处理函数之前就被拒绝：二维码打开的是纯文本 `401 unauthorized`，接入码签不出来，口袋设置页也没有可批准的申请——同一个默认值还拒绝了 PWA 资源和平台回调。插件的三个结构化注册类型（`PairingRouteRegister`、`WebServerLike.register`、`registerBotCallbackRoutes` 的参数）现在要求 `auth: 'anonymous'`，漏写在本插件内就是编译错误。匿名放行之前，每个请求仍然经过 Connection 的 Host/Origin 围栏，配对处理函数也保留自己的围栏、body 与票据检查。

**验证** —— `plugins/prism-pocket` vitest：33 个文件 290 条用例全绿（新测试加入前的基线：32 文件 287 条，全绿）。准入回归测试（`tests/pairing/admission.spec.ts`）在修复前按预期红掉——`/pocket-pair` 与 `/pocket.webmanifest` 上 `expected 401 to be 200`——修复后通过。`tsc -b packages/client/connection/tsconfig.host.json` 退出码 0；口袋 `tsc -p tsconfig.json --noEmit` 从基线 33 个错误降到 21 个，零新增（12 个消除；其余为 fresh worktree 的既存解析错误）。真实栈探针（构建后的插件挂载在真实 WebServer 与 Connection 上）在修复前对五条探测路由全部 401，修复后应答：配对页 200，票据 200 并带 8 位接入码，状态 200 `pending`，清单 200，微信回调 404 `not configured`（处理函数自己的应答）。`verify-translation-pairing` 报告新文档配对一致；`verify-md-wrap` 干净。评审结论：DELIVER，无严重问题。

**过程记录**

- 口袋测试套件的 webserver 替身直接调用处理函数、从不应用认证策略，所以配对功能测试全绿、而真实环境中每个无 cookie 请求都被拒绝；当 bug 出在路由准入上时，回归测试必须挂载真实 WebServer。
- 上游同步引入了 `auth ?? 'required'` 的路由默认值，而通过结构化类型注册路由的树外插件拿不到任何编译期信号；结构化类型现在要求该字段。
- 全新 worktree 没有 vendor 构建产物，插件 tsconfig 的构建声明路径会回落到 node_modules；要导入真实的 webserver 与 connection 类型，先得 `tsc -b` 构建 connection 的 host 链。
- 树外插件被 gitignore 的锁文件有两份过时副本，各自与 `package.json` 在不同处不符（一份缺被删除的 devDependency，一份缺新增项）；手工对齐 importer 块后恢复冻结安装，未触碰任何解析结果。
- 在代理沙箱里，lefthook 的 job 子 shell（由 lefthook.exe 拉起的 msys bash）在创建 `\BaseNamedObjects` 时以 `0xC0000022` 死亡，而直接拉起同一个二进制没问题，因此提交留给作者在自己的终端完成。

## [S1] 问题

手机扫描口袋二维码后看到的是 `401 unauthorized`：`/pocket-pair` 配对页没有加载，所以接入码不出现，口袋设置页也没有可批准的申请。插件在已认证的 `/api` 通道之外注册的每条路由都没有带 `auth` 策略，而 `WebServer` 把缺失的 `auth` 解析为 `required`，即要求会话 cookie——手机、平台回调、清单拉取都不携带它。同一个默认值还拒绝了 PWA 清单、Service Worker、图标，以及微信和 WhatsApp 的 bot 回调。配对测试挂载的是一个直接调用处理函数的 webserver 替身，没有任何测试经过路由准入；这就是 [pocket-device-pairing](pocket-device-pairing.zh.md) 测试全绿而无 cookie 的手机被拒绝的原因。已经对同一个 `IP:端口` 持有 cookie 的手机能通过 `required`，所以有的设备能配对，有的在地址或端口变化、cookie 过期后失败。

## [S2] 设计

### S2.1 路由策略

插件注册到 webserver 的九条路由各自声明 `auth: 'anonymous'`：配对页及其 `request`、`status`、`cancel` 三个操作；清单、Service Worker、图标；微信和 WhatsApp 回调。`anonymous` 让 Connection 的 `webserver/authorize` 监听者仍留在请求路径上，所以 Host/Origin 围栏照常在每个处理函数之前执行，配对处理函数也保留自己的 `isTrusted` 检查。`/api` 下的 fetch 路由不变。

### S2.2 结构化注册类型

插件通过结构化类型读取 webserver（它不带 workspace 类型依赖一起发布），所以 TypeScript 报不出缺少 `auth` 的路由对象。`PairingRouteRegister`、`registerBotCallbackRoutes` 的路由参数、`WebServerLike.register` 各自要求 `auth: 'anonymous'`，漏写在本插件内就是编译错误。

### S2.3 回归测试

`tests/pairing/admission.spec.ts` 在插件 `apply` 旁挂载来自源码的真实 `WebServer` 和真实 Connection 插件，然后向监听端口发送不带 cookie 的 HTTP 请求。它断言配对页、一张票据、三个 PWA 资源、两条回调路由都由各自的处理函数应答，并断言同一台服务器上未带 `auth` 注册的路由仍应答 401。修复之前该测试因所报告的原因失败；默认策略若再变化，它也会继续失败。

### S2.4 文档

三处注册点的 JSDoc 写明策略及其原因。插件 README 已把这些路由描述为匿名，保持不变。应用根路径上上游 `remote-connection` 的登录页（"配对此设备"）是另一套配对系统，不在范围内。

## [S3] 范围

- 范围内：`plugins/prism-pocket`（三处注册点及其结构化类型和 JSDoc、一份回归测试、本文档）。
- 范围外：WebServer 的默认策略；Connection 的围栏；上游 `remote-connection` 配对页及其设置区块（桌面壳不注册该区块）；配对页文案与重试行为；防火墙与网络可达性。

## Tasks

- [x] T1: 基于真实 WebServer 与 Connection 的回归测试，修复前为红 (depends: none)
- [x] T2: 配对路由声明 `auth: 'anonymous'`；结构化类型与 JSDoc (depends: T1)
- [x] T3: PWA 资源与 bot 回调声明 `auth: 'anonymous'`；结构化类型与 JSDoc (depends: T1)
- [x] T4: 口袋测试套件通过、typecheck 无新增错误、文档配对记录 (depends: T2, T3)

## [S4] 验收

- [x] 无 cookie 时 `GET /pocket-pair` 应答 200 并返回配对页。
- [x] 无 cookie 时 `POST /pocket-pair/request` 应答 200 并返回接入码。
- [x] 无 cookie 时清单、Service Worker、图标应答 200，微信和 WhatsApp 回调路由到达各自的处理函数。
- [x] 同一台服务器上未带 `auth` 注册的路由仍应答 401。
- [x] 口袋测试套件通过，插件 typecheck 无新增错误。
