# 调研记录 · 2026-11-27
核对范围包括上游架构、生成的 CLI 帮助和 npm 发布的 @deepseek-ai/dsh-headless、dsh-base、dsh-webhook-github 0.2.2-rc.5。下面区分上游接口、项目取舍和测试范围。

## 外部如何触发
headless profile 在 base 上叠加 startup 与 runner。调用方启动 `dsh --profile headless --json -`，通过 stdin 提交任务。每次默认创建并持久化一个独立 Session，任务完成后进程退出。headless 没有 HTTP 监听器。需要 HTTP ingress 的部署可以组装 webServer 与 webhook 插件；SDK 是独立的 stdio JSON-RPC profile。[架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) · [CLI 帮助](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md)

## 如何取结果
headless 可以在没有 UI 的情况下读取工作区、分析并返回文本。本项目直接把已分文件的补丁和可信基线上的贡献指南放入 stdin。发布包 lib/json-stream-*.js 中 finish 写出含 type、sessionId、reason 和 text 的 final 事件。调用方要求退出码为零、最后一条事件是 final 且 reason.kind 为 completed，再把 text 当作 JSON 解析并验证路径、维度、严重程度、行锚点。NDJSON 只保证事件格式，不能保证模型生成的业务 JSON 有效。[headless 文档](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/bundle/headless)

## 凭证与外部 API
官方 GitHub 适配器声明注入 webServer、webhookRuntime 和 credentials，配置传 secretEnv 凭证引用；收到请求时通过 ctx.credentials.resolve 取值，验证原始请求体签名后才分发事件。它处理入站请求。出站实现的另一个例子是 web-deepseek-api：搜索和抓取沿用会话模型路由的凭证与 origin。headless 默认从启动环境或 .env 获取模型 key。本项目把 GitHub REST 请求限定到 api.github.com，由父进程从 GITHUB_TOKEN 构造 Bearer 头；模型进程只继承运行必需变量与 DEEPSEEK_API_KEY，在临时工作区和单独的 DSH_HOME 中运行。[GitHub 适配器](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/webhook/webhook-github) · [官方 PR 工作流](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/github-review.md) · [出站 API 插件](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/web/web-deepseek-api)

## 取舍
上游已有 GitHub review 集成。这里的交付重点是按文件验证行号、输出 JSON、按严重程度一次提交行内 review，以及离线回放。npm 包通过 dsh.bundle.patch 暴露原生配置层；独立 CLI 在每个 runner 调用中显式传同一 overlay，避免改变用户的默认 profile。GitHub token、发布决策和 POST 请求都位于插件配置层之外。离线测试验证协议和编排，真实模型回复以及具体仓库的机器人权限需在接入时验证。[GitHub review REST 契约](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request)

## 本次验证记录
16 项离线测试通过。对官方 CLI 的 --dump-config 结果逐项检查，21 项 overlay 设置全部匹配，headless-runner 仍在配置中。临时安装完整 Harness 时 npm 下载连接重置；合并配置已经取得，未验证真实模型推理或向真实 PR 提交评论。GitHub 响应的来源与裁剪范围在 tests/fixtures/README.md 中记录。
