# dsh-pr-reviewer

让 dsh 自动做 PR 第一轮代码审查

**输入一个 PR，输出带行号的 JSON 报告，或直接提交 GitHub 行内 review。** 每个文本文件单独进入一个 DeepSeek Harness headless 会话。项目将所有结果合并后一次发布；存在 `blocking` 时提交 `REQUEST_CHANGES`，其余情况提交 `COMMENT`。GitHub topic 为 `dsh-plugin`。

## 本地安装

使用 Node.js 24.9 或以上版本。在解压后的项目目录执行：

```sh
npm ci
npm install --global @deepseek-ai/dsh@0.2.2-rc.5
npm link
dsh-pr-reviewer --help
```

从环境变量提供 `GITHUB_TOKEN` 和 `DEEPSEEK_API_KEY`。前者需要目标仓库 Contents 读权限，以及 Pull requests 读权限（dry-run）或写权限（发布）。后者用于 headless 调用模型。Windows 的非标准 dsh 安装可把 `DSH_CLI_JS` 指向已安装的 `@deepseek-ai/dsh/lib/bin.js` 绝对路径。

```sh
dsh-pr-reviewer review --repo owner/repo --pr 42 --dry-run
dsh-pr-reviewer review --repo owner/repo --pr 42
```

dry-run 仍读取 GitHub 并调用模型，stdout 仅输出最终 JSON，可用 `> report.json` 保存。每个文件的补丁、部分测试变更和贡献指南会发往 DeepSeek。运行 CLI 时使用可信目录，默认读取当前目录的 `.dsh-pr-reviewer.yaml`，也可以传 `--config path/to/reviewer.yaml`。

## GitHub Actions

审查本项目时，将模板提交至默认分支即可。在其他仓库使用时，将本项目的源码及 package-lock.json 放在目标仓库的 `tools/dsh-pr-reviewer/`，复制 [workflow 模板](.github/workflows/dsh-review.yml) 到目标仓库相同位置，在 Actions variables 设置 `DSH_REVIEWER_DIR=tools/dsh-pr-reviewer`。自定义配置放在仓库根目录。

在 Actions secrets 新建 `DEEPSEEK_API_KEY`，GitHub token 由 Actions 提供。模板已包含如下配置：

```yaml
on:
  pull_request_target:
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: write
```

模板只检出事件对应的 **base SHA**。PR head 的内容经 REST diff 进入模型，不安装或执行来自 PR 的代码。仓库、组织和机器人身份策略仍决定能否提交 review；发布被拒时命令返回非零。不要把 checkout 改成 PR head。每次触发可能产生模型费用，包括来自 fork 的 PR。

## 审查配置

```yaml
dimensions:
  bugs: true
  tests: true
  errors: true
  style: false
ignore:
  - "**/package-lock.json"
  - "**/generated/**"
  - "**/*.min.js"
```

提供 `ignore` 会替换默认忽略列表。未指定的维度默认开启。风格审查读取 base 提交中的根目录 CONTRIBUTING.md，并参考 diff 上下文。测试审查参考同一 PR 的测试文件变动，对截取的上下文明示其范围。二进制、仅重命名或仅权限变化的文件记录在 `skipped`。

## 报告示例（节选）

```json
{
  "repo": "example/orders",
  "pr": 42,
  "event": "REQUEST_CHANGES",
  "reviewed": ["src/orders.ts"],
  "skipped": [],
  "findings": [{
    "path": "src/orders.ts",
    "side": "RIGHT",
    "start_line": 28,
    "end_line": 29,
    "severity": "blocking",
    "dimension": "errors",
    "message": "支付失败时仍将订单标记为已支付。请在写入前处理拒付结果，并增加拒付用例。"
  }]
}
```

`LEFT` 和 `RIGHT` 分别使用旧文件和新文件行号。只有锚定到同一个 diff hunk 的变更行才可发布。报告另含 base/head SHA，成功发布后含 review_id。blocking 表示有明确证据且应在合并前修复，warning 表示具体风险，suggestion 为可选改进，info 为事实提示。合并限制由 GitHub 分支保护规则决定。

**这个工具不能替代人工 review，只做第一轮筛查。** 模型可能误报，也可能遗漏跨文件约束。未发现问题时只提交普通评论。单文件文本补丁超过 160,000 字节、API 列表不完整、模型返回无效 JSON、行号无效或快照发生变化时会中止。修复后重跑；单文件模型调用超时为 4 分钟。

## 插件与测试

包通过 `package.json → dsh.bundle.patch` 暴露 headless 审查配置；CLI 会自动加载该 overlay。需要在专用 profile 挂载时，可运行 `dsh plugin --profile <profile> add /absolute/path/to/dsh-pr-reviewer`。审查配置会禁用该 profile 的多项工具，建议使用专用 headless profile。CLI 每个文件使用临时独立 DSH_HOME，运行结束后清理。

```sh
npm test
```

离线测试拦截 HTTP transport 并 mock 分析器。测试记录来源见 [fixtures](tests/fixtures/README.md)。架构、凭证与实现取舍见 [NOTES.md](NOTES.md)。

发布到自己的 GitHub 仓库后，可在该仓库设置描述与主题：

```sh
gh repo edit OWNER/dsh-pr-reviewer --add-topic dsh-plugin --description "让 dsh 自动做 PR 第一轮代码审查"
```
