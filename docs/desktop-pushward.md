# 手机灵动岛显示进度（PushWard）

2026-12-22 用户：「iOS 的网页也能联动灵动岛？」「尽量不要付费的」。iPhone 的灵动岛和锁屏实时活动只能由 App 显示，网页做不到；自己做 App 又要每年付费的苹果开发者账号。所以借用免费的 **PushWard** App：电脑调它的接口，它负责把实时活动推到 iPhone 上。

## 手机上要做的（一次）

1. 在 iPhone 的 App Store 搜 **PushWard**，安装（免费，有内购，免费档就够）。
2. 打开 PushWard，按它的引导登录，允许它发通知和显示实时活动。
3. 在 PushWard 里新建一个集成 Key（Integration key，`hlk_` 开头），复制。
4. 电脑上 Super Agent →「设置」→「其他」→「手机灵动岛显示进度」：把 Key 粘进去点「保存」，点「测试连接」（只读账户，不占次数），再打开开关。
5. 想先看看样子，点「在手机上试一下」：灵动岛会出现一条「试一下：灵动岛进度」，20 秒后自动收掉（占 2 次）。

## 什么时候推、推什么

每件活只分几大段（[live-phase.js](../desktop/src/live-phase.js)），段一换才推一次：

| 楼层 | 几段 | 灵动岛上那句话 |
| --- | --- | --- |
| 开发 | 规划 → 开发 → 验收 → 完成 | 在规划 / 大纲写好了 / 在写代码 / 全部做完了，等你验收 / 在 GitHub 上等你合并 / 已交付 |
| 研究 | 路线图 → 实验 → 收尾 | 在准备实验路线图 / 在跑基线 / 在做第 N 轮实验 / 实验已结束 |
| 调研、写作 | 准备 → 写作 → 复核 → 交付 | 在准备 / 在写 / 在独立复核 / 已交付 |

另外三种变化也推一次：开始**等你**（橙色，话就是简报里那句「等你…」）、不再等你、**做完**（绿色，实时活动结束，锁屏上留 30 分钟）。研究层被暂停时灰色收掉。模块数、百分比、训练曲线这些一直在变的数**不推**，所以一件开发的活从头到尾大约 4 到 8 次。

一个新样子要稳住 15 秒才推，来回闪的不推；同一个样子不推第二次。只为正在干活或在等你的活开新的实时活动，做完、没动静的不开。

发出去的只有：项目名、任务的头 40 个字、这一段的名字和那一句话。没有命令、文件、路径、地址。

## 免费档的限制怎么守

PushWard 免费档：每月 250 次实时活动更新，同时最多 5 条（App Store 介绍页）。电脑这边：

- 同时最多开 5 条，多的等前面的收掉再开。
- 本地记这个月推了几次（「测试连接」会用 PushWard 报的真实用量校准）。只剩 6 次时停掉新的开始和换段，留给收尾；下个月自动恢复。
- PushWard 回 429（次数用完）就暂停到它说的重置时间；Key 不对（401/403）就停，换 Key 后恢复；连不上就 5 分钟后再试。
- 推不出去只在设置里那一行记一句错，**绝不影响干活**。
- 关掉开关、换 Key、删 Key 时，手机上亮着的会先收掉。

## 接口（给维护的人）

[pushward.js](../desktop/src/pushward.js)，地址写死 `https://api.pushward.app`，`Authorization: Bearer <Key>`：

- `POST /activities` `{slug, name, priority, ended_ttl, stale_ttl, dismissal_ttl}`：开一条（新开的是 ended 状态，不占次数）。slug 是 `sa-` 加项目文件夹和任务 id 的哈希。
- `PATCH /activities/{slug}`（`application/merge-patch+json`）`{state: "ongoing" | "ended", content}`：开始、换段、结束，每次算一次更新。`content` 用 steps 模板：`template, progress, state, icon, subtitle, current_step, total_steps, step_labels, accent_color`。
- `GET /auth/me`：「测试连接」读 `live_activity_updates_used / _limit`、`quota_resets_at`。

接线：main.js 在 `send()` 里和 `cardPushSoon` 同样的那些频道、`tellPhone` 和每分钟各叫一次 `pushward.soon()`；`check()` 读 `phoneActions.listProjects({ allRooms: true })` 的简报，每个 room 的 `phase` 由 neighborhood.js 用 `phaseOf` 写进去。设置 `settings.pushward`（默认 false），Key 在 secrets.js 的 `pushward`。测试 `desktop/test/pushward.test.js`。

真机效果（图标、颜色、几段的画法）要在 iPhone 上看；PushWard 的 steps 模板怎么画由它的 App 决定。
