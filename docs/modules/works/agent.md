# 作品

[返回代码地图](../../../README.md#代码地图)

2026-12-22 用户发来 Claude App 的 Artifacts 页：「还有Claude的这个功能」。四道题的答案：摆成多宝格；手机也有，能打开用；分享是一条公开链接；先做自己的，「逛逛别人做的」和愚公收作品放到下一步。

作品就是已经交付的东西，不用用户登记。页面不另存一份内容，每次从各处现读；这里只存自己的账：`<userData>/works/works.json`（每件用过的端口、看过的时间、公开过的链接）。

| 用户动作 | 入口与状态 |
| --- | --- |
| 看各项目做成的东西 | [works.js](../../../desktop/src/works.js) 的 `Works.list`：放进项目的网页、写作层论文、调研层结论、研究层曲线、选定的设计稿。没有可打开内容的（例如命令行脚本）不列。电脑页 [works-page.js](../../../desktop/src/renderer/works-page.js) 的 `arrange` 排格子，手机页 [mobile/works.js](../../../desktop/src/mobile/works.js) 一张卡一件，两边的样子都由 [work-face.js](../../../desktop/src/renderer/work-face.js) 画。 |
| 点开就用 | `Works.start` 在 127.0.0.1 上只提供这件作品自己的文件（[works-site.js](../../../desktop/src/works-site.js) 的 `folderSite`、`serve`；点开头的文件、密钥样子的文件名、链接到外面的都不给）。端口固定，作品自己存的东西下次还在。需要先构建的 Node 项目在私有副本里 `npm run build`，项目文件夹不动。自己带服务器的程序沿用项目原来的启动方式，只能在电脑上开。 |
| 手机上点开 | [phone.js](../../../desktop/src/phone.js) 的 `work-open` 发一个 12 小时的随机地址 `/w/<票>/`，只能取这件作品的文件；手机被移除立即失效。作品在没有来源的隔离框里跑，拿不到手机的凭证；它的 localStorage 由 `workStorage` 垫片代替，内容存在这台手机上。电脑要开着。 |
| 底下说一句想改哪里 | `Works.say` 交给那个项目的总管，和在聊天室说一样。 |
| 公开一条链接、更新、收回 | [works-share.js](../../../desktop/src/works-share.js) 的 `WorksShare`：用户自己 GitHub 上的公开仓库 `super-agent-works`，一件一个文件夹，开 GitHub Pages。先 `check`：像密钥的内容直接拦下；邮箱、手机号、本机路径列在「请你定夺」卡片上，默认「先不了」。只有真人点了「公开」才上传。仓库里没有 `.super-agent-works` 标记就不碰；普通推送，不强推。收回会删掉文件夹，但那个仓库的 Git 历史里还在，收回后的提示会说明。 |
| 随项目归档一起导出 | `Works.delivered(folder)`：一个项目的作品和各自的文件，论文另带证据清单和 PDF，由 [project-export.js](../../../desktop/src/project-export.js) 收进归档。要先构建或运行的给 `null`，不替用户做。 |
| 存成一个文件 | `works-site.js` 的 `single`：样式、脚本、图片都并进一个 HTML；并不进去时改成 zip。 |

## 验证

在 `desktop` 中：

```sh
node --test test/works.test.js test/phone.test.js
xvfb-run -a node test/works-e2e.js
node test/phone-e2e.js
```

`SUPER_AGENT_WORKS_SHOTS` 存截图，加 `SUPER_AGENT_E2E_DARK=1` 看深色；`SUPER_AGENT_WORKS_FILM=<文件>.mp4` 录屏。数据由 `test/works-seed.js` 造，GitHub 是 `test/fake-gh.js`，不联网。真的 GitHub Pages 上线没有自动测试。
