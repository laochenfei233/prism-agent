---
kind: upgrade-guide
description: "Curator 设置节从设置页移至记忆页，@prism/prism-core/client 移除 curator 导出。"
---

# 将 Curator 设置移至记忆页

[English](guide.md) | 中文

## 变更

每日记忆与 wiki Curator 控制项此前位于设置页名为「知识管家」的设置节（`settings.section` id `curator`），`@prism/prism-core/client` 导出 `CURATOR_NS`、`CuratorSection`、`CuratorSectionProps`、`createCuratorApi`、`CuratorRequestError` 与 `CuratorApi`。这些设置现位于「记忆 → 每日巡检」，上述客户端导出已移除。Host 路由 `/api/prism-core/settings` 与 `/api/prism-core/settings-apply`、`prism-core` 设置键以及已保存的 Curator 配置保持不变；自定义设置页或导入已移除客户端导出的浏览器构建会受影响。

## 迁移

1. 更新任何注册或导入 `curator` 设置节的浏览器代码。改经 `POST /api/prism-core/settings` 与 `POST /api/prism-core/settings-apply` 读写 Curator 设置（请求与应答 JSON 不变），或使用记忆页的「每日巡检」标签，而不再调用 `createCuratorApi` 与 `CuratorSection`。
2. 从自定义词典与插槽注册中移除 `settings.curator` 引用；巡检面板的双语文案现由记忆页的 `prismMemory.panel` 词典拥有。
3. 用 `pnpm run build` 重建 Web 客户端，打开侧边栏「记忆」面板并选择「每日巡检」标签。确认开关、运行时刻与自有巡检行状态反映已保存配置，保存后在下一次调度生效，且设置页不再列出「知识管家」。
