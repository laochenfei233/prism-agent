---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-prism-core-message-source

[English](2026-12-05-prism-core-message-source.md) | 中文

## 概述

Prism core 的 Curator 报告帧携带自己的消息来源变体，读者可以据此把定时 Curator 报告与人类轮次或其他插件的帧区分开。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-prism-core-message-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-cron-source-retirement"
    after: "48e62ae803ec10827d2649cf27fdf0101af47321b78dda67db2091e007a1c055"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-cron-source-retirement"
    after: "1b8e6c9bab9fd8076fb142f19ef47e052bc053dfed7990cdc7c6f0bf577e5d2b"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-cron-source-retirement"
    after: "f5245297a020476561dac8240972513710c97bdd271f6be6e0eb15d948fbfbb6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-cron-source-retirement"
    after: "11e89923e6c15800a8deb3b62a296e0ee9837d7bf3d0a66d3eb301331174af8b"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

本次变化在四个事件根的消息来源联合中新增一个 `prism-core` 成员，且保留全部既有成员，因此历史日志读取不变。早于此变化的读者遇到已存储的 `prism-core` 来源时，会把它当作未知的插件来源：该字段原样透传，除产出帧的构造方外没有任何读取行为依赖这个种类，因此失败形态是「缺少行为」而非数据损坏。现有读者接受每一个历史取值，因为没有成员被移除或收窄。联合按声明保持可合并扩展（`MessageSourceMap`），判别字段不动，Session 头版本不变。

<a id="verification"></a>
## 验证

记录之后 `pnpm run persistence-changes --check --json` 通过。`node node_modules/vitest/vitest.mjs run packages/prism/prism-core/tests`（95 个测试）经真实的 `agent/pre-step` 瀑布与 stub schedule 服务端到端驱动这些帧，并断言追加帧的来源种类与形态；`packages/prism/prism-memory/tests` 与 `packages/prism/prism-wiki/tests` 在来源联合扩展后保持全绿。

<a id="dev-note"></a>
## 开发备注

无。
