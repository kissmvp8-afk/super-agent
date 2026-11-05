# Lark 普通开发命令事件：离线 HTTP 认证适配

## 已实现与范围

`LarkHTTPVerifier` 可作为 `CommandInbox` 的 verifier 注入。只接受已验签的 v2 `im.message.receive_v1`、绑定应用及租户的人工用户私聊文本。随后收件箱再次检查应用、租户、聊天、用户的精确白名单，并以平台 message_id 持久去重。只得到待规划意向，不自动审批或执行。

保留原始请求字节用于签名，解码 message.content 的 JSON text 后原样保存文字，不从文字内容、display name、user_agent、用户提供的 verified 标志或 user_id 猜测身份。发送者取已认证事件的 sender.sender_id.open_id，与应用绑定的白名单精确匹配。拒绝 bot/app、配置的本机器人 open_id、外部租户、其他聊天、群聊、图片、卡片和其他事件。

本轮未创建 HTTP 服务、注册真实事件订阅、安装 SDK、保存凭据或连接 Lark。测试全为合成事件和假密钥。适配通过不代表机器人已上线。

## HTTP 验证

- 必须提供非空 Encrypt Key 与 Verification Token，这是本实现更严格的运行策略，不支持纯 token 的生产命令入口。
- 签名核对官方协议：SHA256(timestamp + nonce + Encrypt Key + 原始 body bytes) 的小写十六进制；不是 HMAC，不能用重新序列化 JSON 替代原始 body。比较使用常量时间函数。
- 签名验证在解密之前，普通事件同时验证 header.token、header.app_id、header.tenant_key 与 event.sender.tenant_key。
- 时间窗默认正负 300 秒，可缩小。该窗口是本地加固策略，不是飞书官方承诺；需要服务器时间同步。平台延迟/重试超窗会拒绝，真实运行前需核对平台重试行为。不能因此改消息 ID 重送。
- 限制原始 body 128 KiB、原文 20000 字符。重复 JSON 字段、非法结构、无效 Unicode 拒绝；错误不包含原始凭据/消息。
- 相同 message_id 重送返回同一收件箱记录。即使重送换 event_id 也不会创建新开发命令；同消息身份但改变正文或来源会拒绝。

加密请求只接受含 encrypt 的外层结构，并要求显式注入 decrypt(ciphertext, encrypt_key) 函数。上线时优先封装官方 Python SDK `lark_oapi.core.utils.AESCipher(key).decrypt_str(ciphertext)`，不要自行写 AES。本模块不导入 SDK，也不自动安装依赖。当前只用假 decryptor 测试调用边界，尚未验证真实密文互通或审定 SDK 依赖版本。

## URL 验证与 WebSocket 不可混淆

`challenge(request)` 是单独的 URL 验证入口：按需解密，检查顶层 type=url_verification 和配置的非空 token，返回 challenge 字典，交给调用方 JSON 编码。官方 challenge 不要求普通事件签名，因此本入口也不要求；不会创建命令、授予权限或证明后续业务链路在线。HTTP 服务未来需要自行分流并提供正确响应码，不能把 challenge 返回值交给命令入口。

官方 SDK 长连接通过应用凭据获得 WebSocket 会话，收到消息后内部走无需重复 HTTP 验签的分派路径。它的可信来源是经过认证的连接与受信回调绑定，不是 payload 中的 `transport=websocket` 或 `verified=true`。本轮故意不提供外部可调用的“跳过认证”入口，不把无签名 WS payload 接到 HTTP verifier。

后续长连接接线应只允许官方 SDK 已认证会话回调进入内部转换器，绑定运行时 app/tenant/source，保留同一持久消息幂等和原文策略。不得把 SDK 的 `do_without_validation` 或同类内部函数暴露为 HTTP API。真实连接、凭据、SDK 版本及 Lark 域名配置仍需授权和联调。地域必须由可信启动配置固定：Lark 使用 open.larksuite.com，飞书使用 open.feishu.cn；不得依据请求字段动态选择密钥或上游域名。

## 官方依据（只读核查）

固定核查 Python SDK commit `0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c`，没有复制其源码或添加运行依赖：

- [普通消息事件官方文档](https://open.larksuite.com/document/server-docs/im-v1/message/events/receive)
- [事件分派与签名/令牌/challenge](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/event/dispatcher_handler.py)
- [普通消息事件模型](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/api/im/v1/model/p2_im_message_receive_v1.py)
- [发送者结构](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/api/im/v1/model/event_sender.py)
- [消息结构](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/api/im/v1/model/event_message.py)
- [长连接客户端及内部派发](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/ws/client.py)

测试：`python -m unittest tests.test_lark_command_events -v`。全量：`python -m unittest discover -q`。
