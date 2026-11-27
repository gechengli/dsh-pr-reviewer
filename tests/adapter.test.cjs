const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { analyze } = require('../cli.cjs');
test('mock dsh process receives stdin, explicit profile, sanitized environment and isolated workspace', () => {
  const vars = {
    DSH_CLI_JS: path.join(__dirname, 'mock-dsh.cjs'),
    GITHUB_TOKEN: 'test-only',
    DEEPSEEK_API_KEY: 'fake-provider-key',
  };
  const previous = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, vars);
    const result = analyze({ path: 'file with spaces.ts' });
    assert.deepEqual(result.findings, []);
    assert.equal(fs.existsSync(result.cwd), false);
  } finally {
    for (const [k, v] of Object.entries(previous))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
});
