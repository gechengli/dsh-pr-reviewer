const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { config, run, patches, anchors, validate } = require('../review.cjs');
const { github, finalResult } = require('../cli.cjs');
const load = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const pr = JSON.parse(load('pull.json')),
  files = JSON.parse(load('files.json'));
const created = JSON.parse(load('review.json')),
  diff = load('pull.diff');
const route = '/repos/octocat/Hello-World/pulls/1';
const finding = {
  path: 'README',
  dimension: 'bugs',
  severity: 'blocking',
  side: 'RIGHT',
  start_line: 2,
  end_line: 3,
  message: '命令与说明之间缺少分隔，复制后会传入错误参数。',
};
function replay({
  rows = [finding],
  dryRun = false,
  options = config(),
  stale = false,
  raw = diff,
  list = files,
  meta = pr,
  previous = [],
} = {}) {
  const calls = [],
    tasks = [];
  let reads = 0;
  const api = github('fixture-only', async (url, init) => {
    const p = new URL(url);
    assert.equal(p.origin, 'https://api.github.com');
    assert.equal(init.headers.Authorization, 'Bearer fixture-only');
    const endpoint = p.pathname + p.search;
    calls.push({ endpoint, ...init });
    if (init.method === 'POST') {
      assert.equal(endpoint, route + '/reviews');
      return Response.json(created);
    }
    if (endpoint === route && init.headers.Accept.includes('diff')) return new Response(raw);
    if (endpoint === route)
      return Response.json(stale && ++reads >= 3 ? { ...meta, head: { sha: 'changed' } } : meta);
    if (endpoint.startsWith(route + '/files?'))
      return Response.json(
        list.slice(
          (Number(p.searchParams.get('page')) - 1) * 100,
          Number(p.searchParams.get('page')) * 100,
        ),
      );
    if (endpoint === route + '/reviews?per_page=100&page=1') return Response.json(previous);
    if (endpoint === '/repos/octocat/Hello-World/contents/CONTRIBUTING.md?ref=' + meta.base.sha)
      return Response.json({
        encoding: 'base64',
        content: Buffer.from('Document commands separately.').toString('base64'),
      });
    throw Error('Unexpected endpoint ' + endpoint);
  });
  const promise = run({
    repo: 'octocat/Hello-World',
    pr: 1,
    dryRun,
    options,
    api,
    analyze: async (task) => {
      tasks.push(task);
      return { findings: rows };
    },
  });
  return { promise, calls, tasks };
}
test('recorded diff, base guide, validated multiline review and publish result', async () => {
  const { promise, calls, tasks } = replay();
  const result = await promise;
  assert.deepEqual(result.findings, [finding]);
  assert.equal(tasks[0].patch, files[0].patch);
  assert.match(tasks[0].baseContributing, /Document/);
  const body = JSON.parse(calls.at(-1).body);
  assert.equal(body.event, 'REQUEST_CHANGES');
  assert.equal(body.commit_id, pr.head.sha);
  assert.deepEqual(body.comments[0], {
    path: 'README',
    line: 3,
    start_line: 2,
    start_side: 'RIGHT',
    side: 'RIGHT',
    body: '**blocking · bugs**\n\n' + finding.message,
  });
  assert.equal(result.review_id, created.id);
});
for (const severity of ['info', 'suggestion', 'warning']) {
  test(severity + ' publishes COMMENT', async () => {
    const { promise, calls } = replay({ rows: [{ ...finding, severity }] });
    assert.equal((await promise).event, 'COMMENT');
    assert.equal(JSON.parse(calls.at(-1).body).event, 'COMMENT');
  });
}
test('dry-run does not POST; duplicates collapse and most severe sorts first', async () => {
  const { promise, calls } = replay({
    dryRun: true,
    rows: [{ ...finding, severity: 'info' }, finding, finding],
  });
  assert.deepEqual(
    (await promise).findings.map((f) => f.severity),
    ['blocking', 'info'],
  );
  assert.ok(calls.every((c) => c.method === 'GET'));
});
test('empty result publishes COMMENT', async () =>
  assert.equal((await replay({ rows: [] }).promise).event, 'COMMENT'));
test('reject stale revision, invalid severity, line, path or disabled dimension before POST', async () => {
  for (const args of [
    { stale: true },
    { rows: [{ ...finding, severity: 'high' }] },
    { rows: [{ ...finding, end_line: 7 }] },
    { rows: [{ ...finding, path: 'elsewhere' }] },
    { options: config({ dimensions: { bugs: false } }) },
  ]) {
    const { promise, calls } = replay(args);
    await assert.rejects(promise);
    assert.ok(calls.every((c) => c.method === 'GET'));
  }
});
test('config and ignore paths', async () => {
  assert.throws(() => config({ dimensions: { test: true } }));
  assert.throws(() => config({ ignore: 'README' }));
  const { promise, tasks } = replay({ options: config({ ignore: ['README'] }) });
  assert.equal((await promise).skipped[0].reason, 'ignored');
  assert.equal(tasks.length, 0);
});
test('deleted and renamed paths use correct GitHub side', () => {
  const patch = '@@ -12,1 +11,0 @@\n-old';
  const [s] = patches('diff --git a/old name b/new name\n' + patch + '\n', [
    { filename: 'new name', previous_filename: 'old name' },
  ]);
  const f = { ...finding, path: 'new name', side: 'LEFT', start_line: 12, end_line: 12 };
  assert.deepEqual(validate({ findings: [f] }, f.path, anchors(s), config().rules), [f]);
});
test('missing diff blocks, incomplete and truncated results fail', async () => {
  for (const args of [{ raw: '' }, { list: [] }, { list: [{ ...files[0], additions: 9 }] }])
    await assert.rejects(replay(args).promise);
});
test('NDJSON requires final completed turn and valid business JSON', () => {
  const final = { type: 'final', reason: { kind: 'completed' }, text: '{"findings":[]}' };
  assert.deepEqual(finalResult('{"type":"session"}\n' + JSON.stringify(final)), { findings: [] });
  for (const text of [
    '{}',
    JSON.stringify({ ...final, reason: null }),
    JSON.stringify({ ...final, text: 'invalid' }),
    '{"type":"tool_call"}\n' + JSON.stringify(final),
  ])
    assert.throws(() => finalResult(text));
});
test('file pagination and binary skip are visible', async () => {
  const list = Array.from({ length: 101 }, (_, i) => ({
    filename: 'asset-' + i,
    status: 'added',
    additions: 0,
    deletions: 0,
  }));
  const raw = list
    .map((f) => 'diff --git a/' + f.filename + ' b/' + f.filename + '\nBinary files differ\n')
    .join('');
  const { promise, calls, tasks } = replay({ meta: { ...pr, changed_files: 101 }, list, raw });
  assert.equal((await promise).skipped.length, 101);
  assert.equal(tasks.length, 0);
  assert.ok(calls.some((c) => c.endpoint.endsWith('page=2')));
});
test('reviews each file with corresponding test evidence and honors disabled checks', async () => {
  const testFile = { ...files[0], filename: 'tests/orders.test.ts' };
  const raw =
    diff +
    diff
      .replace(
        'diff --git a/README b/README',
        'diff --git a/tests/orders.test.ts b/tests/orders.test.ts',
      )
      .replace('--- a/README', '--- a/tests/orders.test.ts')
      .replace('+++ b/README', '+++ b/tests/orders.test.ts');
  const { promise, tasks, calls } = replay({
    dryRun: true,
    rows: [],
    options: config({ dimensions: { style: false } }),
    meta: { ...pr, changed_files: 2 },
    list: [files[0], testFile],
    raw,
  });
  assert.deepEqual((await promise).reviewed, ['README', testFile.filename]);
  assert.deepEqual(
    tasks.map((t) => t.path),
    ['README', testFile.filename],
  );
  assert.equal(tasks[0].testChanges[0].path, testFile.filename);
  assert.equal(tasks[0].testChanges[0].patch, testFile.patch);
  assert.ok(!Object.hasOwn(tasks[0].rules, 'style'));
  assert.ok(calls.every((c) => !c.endpoint.includes('/contents/')));
});
test('GitHub rejection is surfaced and a POST is never silently retried', async () => {
  const calls = [];
  const api = github('fixture-only', async (url, init) => {
    calls.push(init.method);
    return new Response(null, { status: 403 });
  });
  await assert.rejects(api(route + '/reviews', { body: { event: 'COMMENT' } }), /GitHub HTTP 403/);
  assert.deepEqual(calls, ['POST']);
});
test('a repeated identical review is reused', async () => {
  const first = replay();
  await first.promise;
  const { body, commit_id } = JSON.parse(first.calls.at(-1).body);
  const next = replay({ previous: [{ ...created, body, commit_id, state: 'CHANGES_REQUESTED' }] });
  assert.equal((await next.promise).review_id, created.id);
  assert.ok(next.calls.every((c) => c.method === 'GET'));
});
