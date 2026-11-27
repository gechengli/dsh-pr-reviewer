const { matchesGlob } = require('node:path');
const { createHash } = require('node:crypto');

const dimensions = {
  bugs: 'Identify concrete behavior regressions and the input or state that triggers them.',
  tests:
    'Inspect related test changes. Mention a specific uncovered behavior only with evidence. Filenames alone do not prove missing coverage.',
  errors: 'Check newly introduced failure paths, cleanup and error propagation.',
  style: 'Report deviations supported by the base contribution guide or unchanged context.',
};
const severities = ['blocking', 'warning', 'suggestion', 'info'];
function config(value = {}) {
  const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (!object(value) || Object.keys(value).some((k) => !['dimensions', 'ignore'].includes(k)))
    throw Error('Invalid configuration keys');
  const flags = value.dimensions === undefined ? {} : value.dimensions;
  if (
    !object(flags) ||
    Object.entries(flags).some(([k, v]) => !Object.hasOwn(dimensions, k) || typeof v !== 'boolean')
  )
    throw Error('Invalid dimension switch');
  const ignore =
    value.ignore === undefined
      ? ['**/package-lock.json', '**/pnpm-lock.yaml', '**/generated/**']
      : value.ignore;
  if (!Array.isArray(ignore) || ignore.some((s) => typeof s !== 'string' || !s))
    throw Error('Invalid ignore globs');
  return {
    rules: Object.fromEntries(Object.entries(dimensions).filter(([k]) => flags[k] !== false)),
    ignore,
  };
}

// Git quotes non-printable pathname bytes using C-style escapes or octal UTF-8.
function gitPath(path) {
  const escapes = { 7: 'a', 8: 'b', 9: 't', 10: 'n', 11: 'v', 12: 'f', 13: 'r', 34: '"', 92: '\\' };
  let encoded = '';
  for (const byte of Buffer.from(path)) {
    if (Object.hasOwn(escapes, byte)) encoded += '\\' + escapes[byte];
    else if (byte < 32 || byte >= 127) encoded += '\\' + byte.toString(8).padStart(3, '0');
    else encoded += String.fromCharCode(byte);
  }
  return encoded === path ? path : '"' + encoded + '"';
}
function patches(diff, files) {
  const blocks = new Map();
  for (const block of diff.split(/^diff --git /m).slice(1)) {
    const n = block.indexOf('\n');
    const header = block.slice(0, n);
    if (blocks.has(header)) throw Error('Duplicate diff header');
    blocks.set(header, block.slice(n + 1));
  }
  return files.map((file) => {
    const a = 'a/' + (file.previous_filename ?? file.filename),
      b = 'b/' + file.filename;
    const key = [gitPath(a) + ' ' + gitPath(b), a + ' ' + b].find((k) => blocks.has(k));
    if (!key) throw Error('Missing diff block for ' + file.filename);
    const body = blocks.get(key);
    const offset = body.search(/^@@ /m);
    return offset < 0 ? '' : body.slice(offset).replace(/\n$/, '');
  });
}
function anchors(patch) {
  const lines = { LEFT: new Map(), RIGHT: new Map() };
  let left,
    right,
    hunk = 0;
  for (const line of patch.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      left = Number(m[1]);
      right = Number(m[2]);
      hunk++;
      continue;
    }
    if (line.startsWith('-')) lines.LEFT.set(left++, hunk);
    else if (line.startsWith('+')) lines.RIGHT.set(right++, hunk);
    else if (line.startsWith(' ')) {
      left++;
      right++;
    }
  }
  return lines;
}
function validate(result, path, lines, rules) {
  if (!Array.isArray(result?.findings)) throw Error('Missing findings array for ' + path);
  return result.findings.map((f) => {
    if (
      !f ||
      f.path !== path ||
      !Object.hasOwn(rules, f.dimension) ||
      !severities.includes(f.severity) ||
      !['LEFT', 'RIGHT'].includes(f.side) ||
      typeof f.message !== 'string' ||
      !f.message.trim() ||
      f.message.length > 4000 ||
      !Number.isSafeInteger(f.start_line) ||
      !Number.isSafeInteger(f.end_line) ||
      f.start_line > f.end_line
    )
      throw Error('Invalid finding for ' + path);
    const map = lines[f.side];
    const hunk = map.get(f.start_line);
    if (!hunk || map.get(f.end_line) !== hunk)
      throw Error('Finding outside changed lines: ' + path);
    return {
      path,
      side: f.side,
      start_line: f.start_line,
      end_line: f.end_line,
      severity: f.severity,
      dimension: f.dimension,
      message: f.message.trim(),
    };
  });
}
function payload(report) {
  const counts = severities
    .map((k) => k + ' ' + report.findings.filter((f) => f.severity === k).length)
    .join(' · ');
  const body = [
    '**dsh-pr-reviewer**',
    counts,
    'Reviewed ' + report.reviewed.length + ' file(s). Skipped ' + report.skipped.length + '.',
    ...report.skipped.map((f) => '    ' + JSON.stringify(f)),
  ].join('\n\n');
  if (body.length > 60000) throw Error('Review summary exceeds GitHub body limit');
  return {
    commit_id: report.head,
    event: report.event,
    body,
    comments: report.findings.map((f) => ({
      path: f.path,
      side: f.side,
      line: f.end_line,
      ...(f.start_line === f.end_line ? {} : { start_line: f.start_line, start_side: f.side }),
      body:
        '**' + f.severity + ' · ' + f.dimension + '**\n\n' + f.message.replaceAll('@', '@\u200b'),
    })),
  };
}
async function run({ repo, pr, dryRun, options, api, analyze }) {
  const root = '/repos/' + repo,
    pull = root + '/pulls/' + pr;
  const meta = await api(pull);
  if (meta.changed_files > 3000) throw Error('GitHub files API limit exceeded');
  const check = async () => {
    const now = await api(pull);
    if (now.head.sha !== meta.head.sha || now.base.sha !== meta.base.sha)
      throw Error('PR changed during review; rerun');
  };
  const files = [];
  for (let page = 1; ; page++) {
    const batch = await api(pull + '/files?per_page=100&page=' + page);
    files.push(...batch);
    if (batch.length < 100 || files.length >= meta.changed_files) break;
  }
  if (
    files.length !== meta.changed_files ||
    new Set(files.map((f) => f.filename)).size !== files.length
  )
    throw Error('Incomplete file list');
  const diff = await api(pull, { diff: true });
  const parts = patches(diff, files);
  await check();
  let guide = '';
  if (options.rules.style) {
    const doc = await api(root + '/contents/CONTRIBUTING.md?ref=' + meta.base.sha, {
      optional: true,
    });
    if (doc?.encoding === 'base64')
      guide = Buffer.from(doc.content, 'base64').toString('utf8').slice(0, 16000);
  }
  const report = {
    repo,
    pr,
    head: meta.head.sha,
    base: meta.base.sha,
    reviewed: [],
    skipped: [],
    findings: [],
    event: 'COMMENT',
  };
  const ignored = (path) => options.ignore.some((glob) => matchesGlob(path, glob));
  const testChanges = files
    .map((f, i) => ({ path: f.filename, status: f.status, patch: parts[i] }))
    .filter((f) => !ignored(f.path))
    .filter((f) => /(?:^|[./_-])(?:__tests__|tests?|specs?)(?:[./_-]|$)/i.test(f.path));
  for (const [i, file] of files.entries()) {
    const path = file.filename,
      patch = parts[i];
    let reason;
    if (ignored(path)) reason = 'ignored';
    else if (!Object.keys(options.rules).length) reason = 'all dimensions disabled';
    else if (!patch && (file.additions || file.deletions))
      throw Error('Missing text hunks for ' + path);
    else if (!patch) reason = 'no text hunks (binary, rename or mode change)';
    if (reason) {
      report.skipped.push({ path, reason });
      continue;
    }
    const lineMap = anchors(patch);
    if (lineMap.LEFT.size !== file.deletions || lineMap.RIGHT.size !== file.additions)
      throw Error('Diff line counts disagree for ' + path);
    if (Buffer.byteLength(patch) > 160000)
      throw Error('Patch exceeds per-file input limit: ' + path);
    const task = {
      path,
      patch,
      rules: options.rules,
      baseContributing: guide,
      testChanges: options.rules.tests
        ? testChanges.slice(0, 40).map((f) => ({ ...f, patch: f.patch.slice(0, 1000) }))
        : [],
      testContextPartial:
        !!options.rules.tests &&
        (testChanges.length > 40 || testChanges.some((f) => f.patch.length > 1000)),
    };
    const result = await analyze(task);
    report.findings.push(...validate(result, path, lineMap, options.rules));
    report.reviewed.push(path);
  }
  report.findings = [...new Map(report.findings.map((f) => [JSON.stringify(f), f])).values()].sort(
    (a, b) =>
      severities.indexOf(a.severity) - severities.indexOf(b.severity) ||
      a.path.localeCompare(b.path) ||
      a.start_line - b.start_line,
  );
  if (report.findings.some((f) => f.severity === 'blocking')) report.event = 'REQUEST_CHANGES';
  await check();
  if (!dryRun) {
    const body = payload(report);
    // An identical review on the same commit should survive an ordinary CI retry.
    const marker =
      '<!-- dsh-pr-reviewer:' +
      createHash('sha256').update(JSON.stringify(body)).digest('hex') +
      ' -->';
    body.body += '\n\n' + marker;
    for (let page = 1; ; page++) {
      const reviews = await api(pull + '/reviews?per_page=100&page=' + page);
      const expectedState = body.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED';
      const found = reviews.find(
        (r) => r.commit_id === report.head && r.body === body.body && r.state === expectedState,
      );
      if (found) {
        report.review_id = found.id;
        return report;
      }
      if (reviews.length < 100) break;
    }
    await check();
    report.review_id = (await api(pull + '/reviews', { body })).id;
  }
  return report;
}
module.exports = { config, run, validate, anchors, patches, payload };
