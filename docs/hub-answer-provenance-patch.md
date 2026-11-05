# 原中台首答来源持久化：独立实验补丁

补丁：`patches/agent-autoloop-22312e1-answer-provenance.patch`。

固定基线：agent-autoloop `22312e16419fc9f542a58044cfbb76f4aec80623`。测试所需16个官方文件位于 `tests/fixtures/agent_autoloop_22312e1/`，附原MIT LICENSE及SOURCE.json。每个文件已对照官方Git blob SHA1校验，另保存SHA256；没有把额外末尾空行作为官方字节。测试仅使用这个固定版本的必要内核/协议子集，不是完整官方测试套件。

## 补丁内容

新增 `kernel/answer-provenance.ts`，修改原 `kernel/http.ts`、`kernel/decide.ts`、`kernel/query.ts`、`protocol/client.ts`、`protocol/job.ts`、`protocol/schema.json`。

- 新增可选platformEvidence，仅允许platform、eventId、appId、tenantKey、operatorTenantKey。字段有界，operator tenant必须与报告tenant一致，操作者须为明确answerers名单中的open_id；这只是形状和范围检查，不是独立平台验证。
- 原HTTP入口仍用现有凭据解析实际channel；body不能覆盖它。owner API忽略调用方伪造的channel或平台证据，来源为owner_credential；链接路径来源为bearer_link。旧通道没有新证据时为channel_legacy，直接内核调用没有明确来源时为internal_unattributed。
- 首次成功采纳ask答案时，在同一个card更新事实中保存answer_provenance：当前card版本、about、actor、实际channel、已经通过原deliveries检查的ref、采纳时间和有限来源报告。来源kind为channel_reported，不是verified/platform_authenticated。
- 同一事实同时登记(channel,app,eventId)的唯一关联。该事件不能再为另一张开放卡贡献首答。
- 原`store.commitLatest`/`commit`把事实日志、card更新和seen索引投影放进同一SQLite事务。没有增加第二数据库或异步来源写入。
- `jobOf`把已经持久化的首答来源作为可选provenance传给context.answers。它仍是hub记录的通道报告，工作台不能仅凭新增字段信任其平台身份。

## 保持的行为和兼容边界

- 已decided或closed卡沿用原先的changed:false路径。不会用后来的点击、错误字段或新证据覆盖首答，旧历史无来源时也不凭by补造来源。
- 本补丁只支持ask首次答案。开放notice若携带platformEvidence直接拒绝且不写入；没有新证据的旧notice保持原关闭流程。已关闭卡仍先返回changed:false，不修改历史。
- 未提交新platformEvidence的旧客户端继续原流程；附带新证据的通道必须有明确非空answerers，否则拒绝。新证据格式错误、角色不符或跨tenant报告会拒绝。
- 新provenance是协议可选字段，历史答案继续省略。schema明确字段、version、kind和平台证据结构，拒绝空object或伪造verified类别；channel角色要求字符串channel/ref，owner/link/internal要求两者null；平台字段拒绝ECMAScript trim意义的纯空白。schema不是安全验证器：跨字段tenant相等、当前answerers授权、实际凭据、投递ref和事件唯一关联仍由内核及可信边界检查，单纯schema通过不能认证来源。新增数据存在原facts/JSON projections中，不需要修改schema.sql或执行ALTER TABLE。没有自动迁移、回填、重新认领或推断旧来源。
- 补丁源码可以逆向应用，但事实日志不应为“降级”而删除。本次验证了源码逆向还原与新日志投影重建；没有执行生产降级或验证所有历史部署版本。

## 信任边界尚未解决

channel凭据认证的是程序，不是自然人。原插件、CLI与SDK之间的可信进程链路尚未改造；原CLI的卡片输出还会丢失逐事件app/tenant，而且legacy总线可能从payload补canonical字段。即便应用CLI三个字段补丁，也还没有可信握手capability或legacy拒绝证明。operator tenant也不属于现有canonical冲突检查。

因此本补丁只是保留“哪个已认证hub通道报告了什么，并被哪次首答原子采纳”的记录。它不能证明stdout来自官方SDK、不能证明真人确实点击、不能把共享token升级成个人身份，也没有自动建立跨应用绑定。生产身份桥接保持关闭。

原插件需要单独审阅后增加受信进程来源/握手检查、逐事件字段核对及参数传递；本次没有悄悄修改插件、CLI安装、通道权限、账号或服务器。

## 实际验证

`python -m unittest tests.test_upstream_hub_provenance_patch -v`

包装测试会校验固定源码blob、复制到临时目录、检查及应用补丁，再用已安装Node 24+运行真实上游TypeScript reducer、node:sqlite存储、query和HTTP处理函数。没有启动网络监听，没有调用真实服务。合成密钥只用于内存HTTP请求验证。

内部13项Node实验覆盖：
- 首答与来源同一事实提交，query传递，投影重建后保留。
- 已决定/关闭卡不覆盖首答，旧历史不补造来源。
- 同事件跨card重放拒绝，错误ref/actor/格式及额外秘密字段拒绝。
- 旧通道兼容，新证据必须有明确answerers；notice拒绝新证据但保留旧关闭流程。
- 实际HTTP处理从凭据确定channel，owner伪造字段不变成平台身份，未认证请求401。
- 投影故障回滚全部事实、来源与索引。
- 真实子进程在事务中退出后全部回滚；提交后退出则首答及来源保留，重试不替换。

未运行完整官方测试套件或静态TypeScript类型检查；没有验收真实SDK/CLI长连接或手机交互。测试通过不等于批准部署。
