---
kind: upgrade-guide
description: "口袋 bot 渠道改为按角色条目存储,每个角色有独立认领码与人设;bots API 形状与配对流程随之变化。"
---

# 口袋 bot 按角色配对,bots API 新增角色

[English](guide.md) | 中文

## 变更

此前版本每个 bot 渠道只存一条绑定,整页共用一个配对码。下一版本起,每个渠道保留自己的凭据,并携带一个或多个角色;每个角色有独立的认领码、可选人设和自己的会话绑定。`pocket/bots.json` 在首次加载时从版本 1 升级到版本 2:旧绑定成为该渠道的默认角色并继承旧配对码,文件原位重写。`/api/pocket/bots` 列表响应中,顶层 `pairingCode` 与渠道级 `sessionId`/`chatId` 字段被每个渠道的 `roles` 数组取代;动作集合变化:`rotatePairing` 现在必须带 `channel` 和 `roleId`,新增 `roleAdd`、`roleUpdate`、`roleRemove`、`bindSession` 与 `patrolCreate`。一个会话在所有渠道上最多被一个角色绑定。口袋页面用户会看到每张渠道卡片各自的认领码,而不再是整页一个码;直接调用 API 的代码受影响。

## 迁移

1. 重启一次应用:存储自动迁移,旧配对码在被消费或轮换前仍然有效。
2. 在口袋设置页的渠道卡片上读取认领码(每张卡片列出其角色的认领码),并像从前一样在聊天里发送 `/start <code>` 来绑定角色。
3. 更新 API 调用方:从 `bots[].roles` 读取角色,用带 `channel` 与 `roleId` 的 `rotatePairing` 轮换认领码,用 `bindSession` 传空 `sessionId` 解绑。
4. 在口袋设置页确认:每张已配置渠道的卡片至少列出一个带认领码的角色,升级后角色正常渲染。
