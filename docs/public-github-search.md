# 公开 GitHub 预检查适配器

PublicGitHubSearch 默认关闭。启用时只向 api.github.com/search/repositories 发一次有超时、大小和数量限制的 HTTPS GET。
查询必须在安装方明确提供的 allowlist 中，并自动限制为公开仓库。没有令牌、Cookie、登录、代理发现、重试或重定向。
它不查私库，不下载源码，不判断许可证，不把搜索结果自动收入资源库。

普通构造器返回 observed 证据；显式注入的测试 transport 一律返回 simulated。HTTP失败、限流、截断、不完整搜索、
错误响应来源、重复/私有/不匹配结果全部失败，不写成“没有结果”。

给正式入口安装绑定：

    search = PublicGitHubSearch(allowed_queries=('sqlite',), enabled=True, limit=3)
    gate = ActionPreflight(task_database, github_search=search, mode='observed')
    binding = ReuseCheckBinding(gate, trusted_context, project_scope, 'sqlite')
    runtime = ProductionActiveRuntime(..., reuse_binding=binding)

任务数据库必须与 gate 相同；task owner和project必须来自已有可信安装/认证来源。只有公共技术关键词进入GitHub，
不把用户需求、规则、资源内容或客户资料拼接到查询。构造不联网，实际 prepare才执行检查。结束后关闭gate。

当前仓库的成熟模块索引和开源资源索引仍为空。检查应如实记录空库，不能把普通组件标成成熟模块。
这条适配器解决真实公开GitHub检索的代码缺口，不代表已启用生产任务、真实消息发送或模型。

前置核查来源：
- https://github.com/kissmvp8-afk/super-agent/blob/docs/knowledge-layout-20261107/knowledge/modules/README.md
- https://github.com/kissmvp8-afk/super-agent/blob/docs/knowledge-layout-20261107/knowledge/resources/README.md
- https://github.com/sqlite/sqlite

本地新增12项适配器测试，外部响应为fixture。真实联网结果须以服务器运行证据另行记录。

2026-11-07：独立服务器候选已实际请求公开 GitHub，并在真实临时中台 HTTP 与新进程恢复中
完成观察门禁验证。SDK、点击者和资源下载仍为模拟。详见 `preflight-integration-validation.md`。
