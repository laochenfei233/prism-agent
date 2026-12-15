---
description: "Prism 家族的核心包：家族状态服务与 /prism 命令、面向 memory 与 wiki 插件的定时 Curator pass、关于设置节，以及官方品牌客户端，供在 dsh profile 上运行 Prism 家族的用户使用。"
kind: "package-reference"
---

# @prism/prism-core

[English](README.md) | 中文

## 概述

Prism core 是 Prism 家族的 Host 侧核心包。`ctx.prismCore` 服务汇报哪些家族成员已加载，并拥有 Curator 调度——在宿主 schedule 服务上每天一次运行 memory 与 wiki 的卫生 pass，向保留的 Curator 会话投递报告帧。`/prism` 操作员命令打印家族报告。客户端面承载家族的「关于」设置节与官方品牌面。[特性文档](../../../docs/compose/specs/prism-core.zh.md)记录设计；[子系统页](../../../docs/subsystems/prism-core.zh.md)记录 Service Definition。

## 目录

- [配置](#configuration)
- [`/prism` 命令](#the-prism-command)
- [安装](#installation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="configuration"></a>
## 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `curatorEnabled` | `true` | 每日 Curator pass 是否运行。关闭后删除两条自有行且不再创建。 |
| `curatorHour` | `4` | 每日 Curator pass 运行的小时（0–23，宿主时区）。 |
| `wikiCuratorAutoReview` | `false` | wiki Curator pass 报告 lint 发现时是否自动派发一次 lint 评审。候选绝不自动派发。 |
| `wikiPromotion` | `true` | memory pass 是否把它晋升的每条主张以 `memory` 来源入列一条待批准的 wiki 评审候选，交给操作员照常人工批准。 |

所有字段均为 volatile：修改后无需重启即重新武装调度。记忆页的「每日巡检」标签经本包的 `/api/prism-core` 浏览器路由读写这些字段。

<a id="the-prism-command"></a>
## `/prism` 命令

`/prism` 为每个已知家族成员打印一行，含在场状态与角色，并附 Curator 状态。它是人主动运行的巡检：不占工具 schema，模型无法调用。

<a id="installation"></a>
## 安装

随货的 web 组合通过 web-app bundle 挂载 `@prism/prism-core`：服务一行、`./commands` 入口一行，客户端面挂在服务行的 `dsh.client` 声明上。源码运行经同样的行解析工作区包。

<a id="model-experience"></a>
## 模型体验

间接地，经本包供给的保留 Curator 会话：Host 半为兄弟卫生 pass 排期，并把每次投递的报告作为一帧通知追加；它自身不发出任何模型请求。

#### KV Cache 影响

这些帧只存在于专用 Curator 会话；普通会话绝不携带。关于设置节与品牌面是浏览器呈现，不增加模型输入。

<a id="known-limitations-and-deferred-work"></a>

## 已知限制与延期工作

- 家族在场状态通过 Host 服务名探测，暴露不了服务的成员（privacy、progress、guardrails、session-autoarchive 包）不会列出。
- Curator pass 与客户端面按 [prism-core](../../../docs/compose/specs/prism-core.zh.md) 交付；本 README 随各界面落地逐步更新。

<a id="dev-note"></a>
### 开发备注

- 本包经 web-app bundle 行发布：关于节、品牌面与 Curator 调度在源码运行与已安装组合里走同一条加载路径——没有外置镜像，也没有 profile 复制步骤。
- 跨插件调用保持结构化：schedule 服务、memory 插件的 dream pass、wiki 知识库的 lint 都收窄为 `src/schedule.ts` 与 `src/passes.ts` 里声明的结构化视图，任一缺席只失去对应的行。
- cordis Service Definition 记录在[子系统页](../../../docs/subsystems/prism-core.zh.md)；在 `pnpm run gen-cordis-catalog` 因十三条既有 `ctx.wikiVault` 类型链接违规而失败期间，其生成目录节为手写投影。
