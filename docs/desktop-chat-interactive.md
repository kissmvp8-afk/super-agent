# 聊天室里边写边长的回答，和追问实验结果

以下截图取自桌面端离线测试，实验和模型回复均为示例。

## 拖动时间标记查看实验

在项目的「实验曲线」页选中一条实验线，拖动上方的时间标记，或直接点图中某处。游标会选中这条线最近的已有数据点，显示轮次和主指标。时间取自该轮运行或轮次的开始记录，只有结束记录时才显示结束时间。选中最近三轮中的一轮时，下方对应的记录会亮起。点「追问这点」把实验名、轮次和结果带入输入框。

![实验曲线中选中第 1 轮，时间标记和记录同步变化](images/chat-ui/cursor.png)

## 比较多轮实验

打开实验详情，门槛图按轮次显示结算时间，训练曲线按步数对齐。跨轮曲线中「—」表示这一轮在这一步没有保留采样。旧曲线只有步数时只显示步数。实时趋势标注收到日志的时间，批量到达的点可能有相同的时间。曲线得到焦点后，可用方向键逐点移动，Home 跳到首点，End 或「最新」恢复跟随更新。

![门槛图和三条训练曲线，右图选中第 100 步](images/chat-ui/curves.png)

实验脚本可以在 `super_agent_metrics.json` 的 `curves` 中提供第三项 Unix 毫秒时间戳。例子中的两次采样相隔一分钟。

```json
{"metrics":{"reward":70.2},"curves":{"reward":[[0,36,1800000000000],[100,70.2,1800000060000]]}}
```

## 回答里的图块

项目总管和各层一边写、页面一边显示。话里需要图的地方直接长出图，不用点名要：有走势画曲线，要你拿主意画岔路，问来不来得及给能拖的排班。简单的问题仍然只有一句话。

![问进展，曲线和岔路跟着话一起长出来](images/chat-ui/answer.png)

| 图块 | 用来说什么 | 你能做的 |
| --- | --- | --- |
| `curve` 曲线 | 几轮、几天的变化。写 `@需求编号` 的线由软件直接读那条实验的记录，新一轮有结果会自己接上 | 拖时间标记，「追问这点」 |
| `fork` 岔路 | 要你拿主意的事：代价、后果、推荐 | 点一条就定，其余收走，等于替你说出来；都不满意就点底下的「以上都不满意，我自己说」，原地写一句 |
| `lanes` 排班 | 几台机器跑多少次、几点跑完 | 拖数量，格子重排；「按这个来」告诉它 |
| `mix` 合计 | 预算、配比 | 拖每一份，看够不够 |
| `pick` 多选 | 从几项里挑几项 | 勾选后一次交回 |
| `bars` 比大小、`steps` 先后、`compare` 对照 | 看的 | |
| `sketch` 现画 | 讲原理、小模拟，上面几种都不合适时由 AI 自己画 | 看它画了什么 |

![AI 现画的小动画](images/chat-ui/sketch.png)

数字从哪来：排班、合计、曲线上的位置都由软件算。AI 自己写进曲线或条形图的数，如果在交给它的材料里找不到，图下面会标「AI 自己写的数，记录里没有」。

现画的图关在隔离框里：不能联网，碰不到软件、文件和账号，写成死循环也只影响它自己那一格。

## 它是怎么一段段出来的

提示词让 AI 先写话（夹着图块）再写动作，写法见 [roles/answers.md](../desktop/src/roles/answers.md)。Claude 本来就能一段段收；ChatGPT（Codex）改用 `codex app-server`，老版本没有它时照旧用 `codex exec`。Kimi、DeepSeek、智谱和 Antigravity 走各自程序自带的 ACP（`acp-live.js`），Grok 本来就逐段打印。程序太旧、接不上时退回原来的办法，写完才给，页面收到后按同样的动效放出来。首页的小区总管和手机聊天用同一套图块。离开了项目，`@需求编号` 的曲线由主进程先换成当时的记录（answer-parts.js 的 `pinned`）；手机上现画的图同样关在隔离框里，由 phone.js 单独给它一条不能联网的规则。

代码：[answer-parts.js](../desktop/src/renderer/answer-parts.js) 读写到一半的回答，[answer-view.js](../desktop/src/renderer/answer-view.js) 边收边放，[answer-blocks.js](../desktop/src/renderer/answer-blocks.js) 画每种图块，[own-words.js](../desktop/src/renderer/own-words.js) 是岔路底下自己说的那一行，[sketch.html](../desktop/src/renderer/sketch.html) 是现画的隔离框，[codex-live.js](../desktop/src/codex-live.js) 接 Codex，[acp-live.js](../desktop/src/acp-live.js) 接 Kimi、OpenCode 和 Antigravity。加一种图块要一起改 answers.md、answer-parts.js 的 `BLOCKS` 和 answer-blocks.js 的 `draw`。
