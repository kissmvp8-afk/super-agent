# 原飞书插件的 ask 自由文字最小补丁

用途：规划阶段，中台机器人发问题卡，用户可以选原按钮，也可以填写具体细节、条件或其他意见。独立命令机器人只负责开发意向入口，不参与这条回路。

来源固定为 agent-autoloop `22312e16419fc9f542a58044cfbb76f4aec80623` 的 `plugins/feishu/channel.ts`。
此处 `channel.ts` 是该文件的衍生版本，`ask-text.patch` 是可审查的差异，MIT 版权和许可保存在同目录 `LICENSE`。不另外实现发卡、长连接、消息更新或中台。

变更仅包括：
- open ask 卡在原选项按钮后增加“其他意见或具体细节”表单。
- 表单提交给原生 `hub.answer(card, { text, by, ref })`，不附带 choice。仅插件提交这一段不裁剪、不解释；原中台 `kernel/decide.ts` 保存时会对 `given.text` 执行 trim，裁剪首尾空白，不保证全链路字节保真。
- 拒绝空白、非字符串、超过 4000 Unicode 码点的回复，以及冲突卡编号、无效身份字段和混合 choice 的文字表单。
- 保留原按钮 `choice` 和 notice“处理说明”表单语义。
- 提取解析/提交函数供离线假 hub 测试；原消息发送与监听循环保持原结构。

## 边界

此文件是供后续对固定版本原安装目录应用的补丁，不是可独立部署的插件包；类型引用仍指向原 host/channels.ts。此轮没有修改任何真实安装或服务，没有凭据、模型、CLI 进程或真实消息。Node 24 的本地测试只导入 render/parseClick/submitClick，不调用插件默认启动函数。

`parseClick` 只做格式检查，不证明身份。原 hub 必须继续校验 channel key、answerers 白名单、实际已送达的消息 ref/卡编号和首个决定。尤其跨卡回调不能仅凭表单名判断可信。

自由文字经原中台裁剪首尾空白后进入后续 worker 上下文，是规划材料，不是批准执行。此补丁没有修改上游核心或另存一份未经裁剪的原始回复；如果业务需要逐字节留证，必须另外设计可信原始输入存档和审计链，当前未实现。工作台 `PhoneApprovals.accept_answer` 仍只接受明确按钮选择，不能把“同意，但……”等文字当作授权。后续规划处理应读取原生 text 并保留条件，必要时再提交明确确认卡。

超时不能假称服务端回滚：提交前失败没有本地乐观状态，提交后响应丢失属于结果不确定。此补丁不自动重试、不伪造 changed、不撤回用户决定，原 hub 仍是唯一卡片状态权威，必须对账后才能继续。测试分别覆盖“提交前超时”和“已提交但响应丢失”。

## 测试与尚未验证

本地命令：`node --test integrations/feishu/channel.test.ts`。
17 项合成测试覆盖表单、旧按钮、插件提交原文（不覆盖中台保存后的保真）、Unicode 长度、空值、非法值、错卡/错误 ref 拒绝传播、超时、不确定结果以及并发重复。

尚未验证：真实 Lark 手机表单渲染/交互、官方 CLI 的实际 form_value 结构和按钮回调 ACK、插件与真实 hub/worker 全链路。当前测试的 hub 为假实现，不替代原中台安全测试。没有将自由文字纳入 Python 批准逻辑，也没有完成规划模块的业务处理。

上游参考：
- https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/plugins/feishu/channel.ts
- https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/protocol/schema.json
- https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/kernel/http.ts

中台文本规范化依据：https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/kernel/decide.ts 。

相较旧插件的输入加严：action_value/form_value 允许字段缺省、JSON 外层 null 或空字符串（作为无载荷）；非空时必须是可解析的 JSON 对象字符串。畸形 JSON、数组、JSON 字面量 null/数字/布尔、对象类型直接传入和纯空白字符串均拒绝，不再静默当缺省。这会拒绝旧插件可能容忍的畸形回调；正常旧按钮与 notice 表单保持兼容。
