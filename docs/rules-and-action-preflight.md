# 规则与行动前复用检查（非模型候选）

2026-11-10 更新：任务安装绑定可提供 `local_reuse=(source,id,reason)`，对已核对适用性的本地模块/资源记录具体选用项。门禁仍检查本地两库及当前规则；第三步保存 `not_needed`，不向 GitHub 发请求。未提供选用项时保留原缺口搜索。选用项必须在该次可见查询中，领取时再次核验资料快照和任务绑定；旧绑定不自动改为新规则。下文的“三处必查”是旧默认流程，当前目标以[六类库说明](../knowledge/README.md)为准。

## 复用与版本基线

本增量基于 `kissmvp8-afk/super-agent` 的固定主线提交
`063b9d0fd0ff482e5b196ede48a0ca74a87c4321`。
修改前已核对 `knowledge.py`、`modules.py` 及两者既有测试的 Git blob SHA。
复用现有 SQLite `KnowledgeStore` 和 `ModuleCatalog`，没有引入数据库依赖、
模型、独立消息服务或新执行窗口。后续增量补入默认关闭的公开 GitHub 搜索适配器，
见 `public-github-search.md`。

## 保存、更新、查询和隔离

- `KnowledgeStore.add(..., kind='rule', ..., source=..., status='confirmed')`
  保存规则原文和来源；也支持 `draft`、`rejected`。
- `supersede` 只从当前版本追加新版本；旧版本保留，禁止分叉，草案不能覆盖已确认规则。
- `search(..., kind='rule')` 默认只返回当前已确认版本；`history` 和 `audit` 保留历史与来源。
- `kind='resource'` 复用同一版本链保存资源目录元数据，不上传、不释放、不执行附件。
- 每次读写都需要显式 `AccessContext` 和精确 `Scope`。租户、项目、客户和租户全局互不隐式继承。
- 对现有数据库只添加不可更新/删除触发器；不重建、不清空旧表。数据库拥有者仍能移除触发器，
  所以这不是登录认证、OS 沙箱或真实多租户安全边界。

规则记录是证据，不是可执行代码，也不能授予权限、覆盖系统安全要求或证明用户已授权后续动作。
本功能不导入助手平台的确认规则。

## 固定的行动前顺序

`ActionPreflight.check` 对一个固定 `ActionRequest` 依次执行并记录：

1. 成熟模块目录：只查 `ModuleCatalog` 的当前 `verified` 元数据。
2. 资源目录：只查 `KnowledgeStore` 的当前已确认 `resource` 元数据。
3. GitHub：调用安装方显式注入的只读适配器 `search(query)`。

每一步都保存查询、限定范围、结果或空结果、时间与证据；失败会记为 `error`，
不会伪装成“没有匹配”，也不会继续后续来源。每个范围最多返回 100 项，属于有界关键词搜索，
不是完整语义检索或穷尽搜索。候选模块的成熟度及来源证据仍是现有目录的声明，不代表自动核验了源码。

GitHub 只接收显式提供的查询字符串，不自动发送规则内容、私有资源或客户资料。
适配器必须独立遵守读取权限和数据分享授权。没有配置真实适配器时，测试使用明确标注的 fixture。
`observed` 表示适配器宣称观察到了证据，不代表这里独立认证了 GitHub、审核结果或代码安全。

## 领取与失败边界

`claim` 需要完全相同的任务、行动标识、阶段、输入 SHA-256 和开发代码提交 SHA。
只有三个顺序检查均成功、证据未过期、规则及相关目录未改变时，才返回 `claimed_not_executed`。
项目范围必须精确匹配；租户全局目录只有显式加入且具备授权时才可查询，不能包含其他项目或客户共享范围。

- 模拟和实际观察两种模式严格分开，模拟证据不能用于 `observed` 领取。
- `action_id` 在同项目、同租户中只能领取一次，包括换一个检查记录重试的情况。
- 同时领取只有一个成功；重启保留证据与领取状态。
- 规则更新、模块退役、资源更新、输入变化、时间回退、过期或 GitHub 失败均不能沿用旧检查。
- 崩溃或丢失领取响应后不自动再次执行，必须先独立核实实际结果。
- `execution_verified` 始终为 `False`：领取不是执行、完成、审核通过、部署或付款授权。

## 集成契约

安装方必须从可信认证层生成上下文，授权动作后再调用门禁，并在真正行动前验证实际输入字节、
提交存在性及隔离环境。`ActionRequest.input_sha256` 应覆盖该次行动完整输入，
`action_id` 必须由任务账本生成并在重试中保持稳定。

现有底层 `PlanningIntake` 的领取仅登记交接，不执行规划；旧 API 没有被偷偷改成生产执行入口。
本轮已将门禁显式接入现有规划领取和离线开发队列，并整合 Athena 入口代码及其必要依赖。
只对明确登记的任务强制执行，不代表已在生产全局启用。详见 `preflight-entrypoint-integration.md`。
本增量没有启动任何真实 Agent、修改模型设置、修改现有运行部署或接通外部发送。

Python API：

```python
from super_agent.action_preflight import ActionPreflight, ActionRequest

# adapter 是可信安装配置；它必须返回 GitHubSearchEvidence。
gate = ActionPreflight(database_path, github_search=adapter, mode='simulation')
request = ActionRequest(action_id, task_id, 'planning', input_sha256)
run = gate.check(context, project_scope, request, query='sqlite version history')
handoff = gate.claim(context, project_scope, run['id'], request, mode='simulation')
# handoff 只表示本地一次性交接；不要把它当成执行成功。
gate.close()
```

## 验证

运行：

```sh
python3 -m unittest tests.test_action_preflight tests.test_knowledge tests.test_modules -v
python3 -m unittest discover -s tests -v
python3 -m compileall -q super_agent/action_preflight.py super_agent/knowledge.py
```

专门测试覆盖规则版本与不可变历史、查询过滤、项目/租户隔离、显式全局范围、顺序和失败记录、
模拟/观察隔离、期限、目录/规则更新、固定输入与身份、重启、重试阻止和并发一次性领取。
测试不访问网络、不读取凭据、不启动模型。标注 `observed` 的单元测试仍是测试夹具，
不是一次真实 GitHub 联调。

## 2026-11-07 集成记录

本分支与独立服务器候选的差异、校验哈希和真实/模拟验证范围，见
[集成与验证记录](preflight-integration-validation.md)。这里的单元测试仍不代表真实外部联调。
