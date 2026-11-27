2026-11-27 通过公开 GitHub REST API 录制 octocat/Hello-World#1。pull.json、files.json 和 review.json 只保留测试所用字段；pull.diff 保留响应字节。review.json 来自已存在的 review GET 列表，回放时用于模拟创建成功的响应。没有为录制 fixture 提交评论。贡献指南、过期提交、分页和异常响应是明确构造的测试情形。

- https://api.github.com/repos/octocat/Hello-World/pulls/1 （JSON 和 application/vnd.github.diff）
- https://api.github.com/repos/octocat/Hello-World/pulls/1/files?per_page=100
- https://api.github.com/repos/octocat/Hello-World/pulls/1/reviews
