# 复用长连接的来源接线：可行性与最小补丁边界

## 当前结论

继续复用原飞书插件及同一个 `card.action.trigger` 长连接消费者。不增加 HTTP 入口、不启动第二个消费者、不改官方 CLI 全局安装、账号权限或部署。

当前固定 CLI 的卡片输出缺少逐事件 app/tenant，原 hub 又不保留首次答案的 channel/ref。仅增加 Python Event 类型、`verified=true` 或一个内存来源标签不能解决认证。正式身份接线仍保持关闭。

## 已证明的数据路径

源码版本：原中台 `22312e16419fc9f542a58044cfbb76f4aec80623`；CLI `v1.0.99`；其 go.mod 使用官方 Go SDK `v3.7.2`。

1. CLI [`internal/event/adapter/lark/websocket/feishu.go`](https://github.com/larksuite/cli/blob/v1.0.99/internal/event/adapter/lark/websocket/feishu.go) 用 `larkws.NewClient(s.AppID, s.AppSecret, ...)` 建立 SDK 长连接。dispatcher 的 HTTP key/token 为空，不能把这误读为对每条事件完成 HTTP 签名验证。这里信任的是官方 SDK 的应用级连接和受保护的本地宿主。
2. SDK [`ws/client.go`](https://github.com/larksuite/oapi-sdk-go/blob/v3.7.2/ws/client.go) 通过 AppID/AppSecret 或 client assertion 获取连接地址。单独构造 Event 对象并不经过这条认证路径。
3. CLI现代 ingress 从 header 提取 event_id/event_type/app_id/tenant_key，保存在 [`model.Event`](https://github.com/larksuite/cli/blob/v1.0.99/internal/event/model/event.go) 的 canonical 字段。它们不是本地根据用户正文推测的。
4. [`consume/loop.go`](https://github.com/larksuite/cli/blob/v1.0.99/internal/event/consume/loop.go) 恢复 canonical 元数据；legacy连接可从payload header补出原本缺失的app/tenant，不能据此宣称它们经过独立核对。冲突检查仅比较event_id/event_type/create_time/app_id/tenant_key，缺失或未声明字段不等于验证失败；operator tenant不在检查范围。随后运行领域Process，再执行jq，最后sink输出。
5. [`events/im/card_action.go`](https://github.com/larksuite/cli/blob/v1.0.99/events/im/card_action.go) 已输出 event_id/operator_id/message_id，但遗漏 raw.AppID/raw.TenantKey。operator_id 明确来自 operator.open_id。
6. [`events/im/register.go`](https://github.com/larksuite/cli/blob/v1.0.99/events/im/register.go) 为卡片配置固定 Process 和 SingleConsumer=true。[`cmd/event/consume.go`](https://github.com/larksuite/cli/blob/v1.0.99/cmd/event/consume.go) 没有 raw/跳过Process选项。jq 在领域 Process 之后、sink 最终输出之前过滤，不能恢复 Process 已丢字段。其他无Process事件可输出原始V2，不代表这个卡片EventKey也支持。

## 隔离启动器能证明与不能证明的事

隔离启动器可以固定已审核二进制、配置目录、profile/app、子进程句柄、输入输出管道及本地事件总线来源。它可以声明“来自这个受信进程”，但不能声明“stdout内容自身携带平台签名”。宿主及CLI本地总线的进程隔离仍需专门验证，不能只凭事件类名断言。

目前没有找到能从 CLI 固定 profile 得到事件固定 tenant 的官方保证：
- [`internal/core/config.go`](https://github.com/larksuite/cli/blob/v1.0.99/internal/core/config.go) 的 AppConfig/CliConfig 没有 TenantKey。
- [`cmd/auth/status.go`](https://github.com/larksuite/cli/blob/v1.0.99/cmd/auth/status.go) 返回 appId 与身份诊断；[`identitydiag/diagnostics.go`](https://github.com/larksuite/cli/blob/v1.0.99/internal/identitydiag/diagnostics.go) 的 --verify 校验机器人信息/用户token，没有给出该事件流只属于某tenant的证据。
- SDK WS bootstrap 没有固定tenant参数。不能据此推断某应用永远只收到同一tenant的事件。

所以管理员手填tenant、显示名匹配、auth status成功或共享token，均不能替代缺失的事件tenant。隔离启动器可以作为来源信任的一层，不能独自修复当前字段缺失。

## 本次提供的可逆 CLI 补丁草案

`patches/lark-cli-v1.0.99-card-provenance.patch` 只修改一个文件：
- 输出 app_id = raw.AppID、tenant_key = raw.TenantKey。
- 从已有原始 operator 对象读取 tenant_key，输出 operator_tenant_key。
- 保持原消费者、SDK连接、事件ID、operator_id、message_id及卡片内容路径；兼容性例外：新增operator.tenant_key字符串反序列化后，错误类型会触发DropMalformed，不能声称所有旧异常payload行为完全不变。
- 字段缺失仍保持缺失，不从配置伪造补全；未来插件必须拒绝缺失或不匹配的来源。

这三个字段不是认证标志，也不使任意CLI JSON可信。它们只避免既有链路丢掉来源值。当前补丁不输出legacy握手状态，单靠三个非空字段无法拒绝legacy模式；必须由可信宿主验证固定启动/握手capability，或另做可证明传递的来源标记并拒绝legacy。这个缺口尚未实现，不能据此放开正式身份消费。operator tenant还需在受信边界独立检查，不能宣称canonical冲突检查已覆盖它。

来源fixture保存在 `tests/fixtures/lark_cli_v1_0_99/card_action.go`，许可见 `docs/licenses/lark-cli-MIT.txt`。离线验证包括官方Git blob ID、固定fixture SHA256、补丁正向适用/逆向还原、修改文件范围和字段来源检查。源文件和LICENSE已精确校正末尾字节，与官方Git blob ID一致。**未构建Go CLI、未跑官方Go测试、未替换本机CLI、未连接平台**。这不是平台联调完成。

## 原 hub 的精确补丁设计与当前实验实现

以下为完整接线分工。当前已实现独立hub实验补丁，见hub-answer-provenance-patch.md；插件/CLI可信进程与legacy握手接线仍未实现，不能先放宽现有消费者：

1. **plugins/feishu/channel.ts，clicked**：在受信CLI子进程输出边界校验 app_id/tenant_key/operator_tenant_key 与受信启动配置及允许用户相符；要求明确非空 answerers。严格提取 event_id、operator_id、message_id、card/choice。不得接任意外部stdin、调用方JSON或把包含更新token的整个事件写日志。保持同一消费者。
2. **protocol/client.ts，hub.answer 的参数类型**：新增有限字段的来源对象，例如 event_id/app_id/tenant_key/operator_tenant_key；不新增“verified”布尔，不上传AppSecret、token或原始秘密字段。
3. **kernel/http.ts，cardAction**：实际channel身份必须来自现有channel凭据解析，不能由body指定。仅channel路径传递来源对象；owner API明确记录owner_credential来源，卡片链接路径明确记录bearer_link来源，不把“本人”“链接”改成某open_id。
4. **kernel/decide.ts，answer首次采纳位置**：在现有answerers与deliveries ref检查之后验证来源形状、ref、actor和允许范围；来源不足则不进入新的身份敏感流程。拿card.about、当前版本和实际channel/ref构造 `channel_reported` 来源记录，保留“受信通道报告”而非“Hub独立验证平台签名”的语义。
5. **同一decide事实内记录首答和来源**：在现有 `put(draft, "cards", id, ...)` 写入choice/answer/by/answer_event时一并写answer_provenance；用现有seen集合或等价索引记录(channel,app,event_id)与card及答案摘要的唯一关联。改内容/改card重放拒绝，closed/decided卡片的后续点击不能覆盖首答来源。不能先写来源再异步改card。
6. **kernel/store.ts 原事务边界**：实际持久层是facts + JSON projections，`commitLatest`/`commit`以BEGIN IMMEDIATE包住事实及投影。`schema.sql`不是这一版实际运行时的关系表实现，不能只改那个文件就声称来源已持久化。把来源与首答放进同一fact才能利用既有原子提交与重建能力。
7. **kernel/query.ts jobOf + protocol/job.ts + protocol/schema.json**：把已持久化的首答来源引用随context.answers明确传递；旧答案无来源时保持unknown/legacy，不按by猜来源。工作台先核实际来源及绑定版本再消费，继续拒绝owner/link/legacy作为Lark真人身份依据。

上述补丁仍依赖受信CLI/插件进程：channel key只认证程序，并不独立认证自然人。若无法证明其来源边界，应保持新来源不可信，不能用新增JSON字段自行完成认证。跨应用用户绑定仍须已有独立可信依据。

## 必须独立复核的实验

- 原CLI字段输出补丁的官方Go测试与构建；缺字段、legacy来源、app/tenant冲突均拒绝。
- 插件输出只能来自固定、受保护的官方CLI子进程；profile/配置切换和总线复用不能串应用。
- 同一callback对应的card/ref/选择及来源一起提交；故障注入证明没有半条来源、半条答案。
- 重复事件、同event换card/actor/ref、并发首答、关闭后重放、重启和投影重建不覆盖首答。
- owner API、链接、旧通道及伪造来源对象不能被误标为平台真人身份。

当前可交付的是可逆CLI元数据补丁草案、hub来源持久化实验补丁、源码证据和缺口清单。身份链尚未贯通；CLI只有静态适用性验证，hub另有真实本地存储事务实验，两者都不批准部署或证明真实平台认证完成。
