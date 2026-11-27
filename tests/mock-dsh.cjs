const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
assert.deepEqual(process.argv.slice(2), [
  '--profile',
  'headless',
  '--patch',
  path.resolve(__dirname, '../review.patch.yml'),
  '--json',
  '--permission-mode',
  'read-only',
  '--approval-policy',
  'never',
  '-',
]);
assert.equal(process.env.GITHUB_TOKEN, undefined);
assert.equal(process.env.DEEPSEEK_API_KEY, 'fake-provider-key');
assert.deepEqual(fs.readdirSync(process.cwd()), []);
const prompt = fs.readFileSync(0, 'utf8');
const task = JSON.parse(prompt.split('\n').at(-1));
assert.equal(task.path, 'file with spaces.ts');
console.log(JSON.stringify({ type: 'session', sessionId: 'mock' }));
console.log(
  JSON.stringify({
    type: 'final',
    sessionId: 'mock',
    reason: { kind: 'completed' },
    text: JSON.stringify({ findings: [], cwd: process.cwd() }),
  }),
);
