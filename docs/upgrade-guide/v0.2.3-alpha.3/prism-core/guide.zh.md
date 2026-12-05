---
kind: upgrade-guide
description: "Prism core 收拢家族身份面：关于节改由 @prism/prism-core 随 web 组合发布，prism-about 本地插件退役，官方品牌客户端并入同一包。"
---

# Prism core 取代 prism-about 插件，并承载官方品牌

[English](guide.md) | 中文

## 变更

关于设置节不再以本地 `prism-about` 插件发布。它现在随 [`@prism/prism-core`](../../../../packages/prism/prism-core/README.zh.md)——家族的 Host 侧核心包——一起发布；该包同时承载原 `@deepseek-ai/dsh-client-ui-brand-official` 拥有的官方品牌面、`/prism` 家族报告，以及面向 memory 与 wiki 插件的定时 Curator pass。桌面壳会在下次启动时从已安装 profile 里移除陈旧的 `prism-about` bundle 行。线上行为没有其他变化：关于节保留 `about` 设置 id、更新源切换与 carrier 缺席时的降级；侧栏标志与首页鲸鱼照常渲染。

## 迁移

1. 重启应用一次：壳会从 profile 的 bundle 列表里清掉退役的 `prism-about` 条目，关于节改由 `@prism/prism-core` 渲染。无需改任何配置。
2. 品牌面无需操作：加载 web 组合的部署保持相同的侧栏标志与首页。
3. 要启用每日 Curator pass，在 patch 层给 `prism-core` 行设置 `curatorHour`（0–23）；不设置即保持关闭。
4. 曾导入 `@deepseek-ai/dsh-client-ui-brand-official`（或其 `./client` 入口）的代码改导入 `@prism/prism-core/client`；`plugins/prism-about` 目录已不存在，下游仓库应删除本地副本而不是更新它。
