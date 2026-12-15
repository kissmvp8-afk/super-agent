# 设计稿存档与版本墙：审阅素材

由 `desktop/test/design-wall-e2e.js` 在真实 Electron 窗口生成。项目、海报、文字和 AI 均为离线合成夹具，不包含用户数据。当前分支已基于 main 的 #279 聊天室布局与 #278 论文事实展示更新。

| 状态 | 浅色 | 深色 |
| --- | --- | --- |
| 三版设计与编号意见 | [浅色版本墙](wall-light.png) | [深色版本墙](wall-dark.png) |
| A/B 分割比较 | [浅色对比](compare-light.png) | [深色对比](compare-dark.png) |
| 尚无设计稿 | [浅色空墙](empty-light.png) | [深色空墙](empty-dark.png) |

[交互录屏（8 秒交互概览）](design-wall-review.mp4)：钉意见 → 聊天互跳 → 增加版本与方案 → 拖动/键盘调整分割线 → 选定方案。

生成方式：

```sh
cd desktop
SUPER_AGENT_E2E_SHOTS=../docs/review/design-wall \
SUPER_AGENT_E2E_VIDEO=/tmp/design-wall.mp4 \
xvfb-run -a node test/design-wall-e2e.js
# 下方比例按原片时长计算为 8 / 原片秒数；保留完整交互顺序。
ffmpeg -i /tmp/design-wall.mp4 -vf 'setpts=<比例>*PTS' -r 24 -t 8 -an \
  -c:v libx264 -pix_fmt yuv420p -movflags +faststart \
  ../docs/review/design-wall/design-wall-review.mp4
```
