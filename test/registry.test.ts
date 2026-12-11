import { expect, it, vi } from 'vitest';
import { loadConfig, configDirectory } from '../src/config.ts';
import { diagnose, DEFAULT_TIMEOUT_MS } from '../src/registry.ts';

it('negotiates MCP and counts listed tools', async () => {
  const config = await loadConfig('test/fixtures/config.json');
  const results = await diagnose({ ...config, connectors: Object.fromEntries(Object.entries(config.connectors).slice(0, 2)) }, configDirectory('test/fixtures/config.json'), 2000);
  expect(results.map(r => r.count)).toEqual([2, 3]);
});
it('uses the default timeout', async () => {
  expect(DEFAULT_TIMEOUT_MS).toBe(10_000);
  const original = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number) => {
    if (delay === 10_000) return original(callback, 0);
    return original(callback, delay);
  }) as typeof setTimeout);
  try {
    const config = await loadConfig('test/fixtures/config.json');
    const result = await diagnose({ version: 1, connectors: { hang: config.connectors.hang! } }, configDirectory('test/fixtures/config.json'));
    expect(spy.mock.calls.some(([, delay]) => delay === 10_000)).toBe(true);
    expect(result[0]?.error).toContain('10000');
  } finally { spy.mockRestore(); }
});
it('runs hanging connectors concurrently', async () => {
  const config = await loadConfig('test/fixtures/config.json');
  const hang = config.connectors.hang!;
  const start = Date.now();
  const results = await diagnose({ version: 1, connectors: { a: hang, b: hang } }, configDirectory('test/fixtures/config.json'), 300);
  expect(Date.now() - start).toBeLessThan(600);
  expect(results.map(r => r.name)).toEqual(['a', 'b']);
  expect(results.every(r => r.error)).toBe(true);
});

it('reports startup failures and continues', async () => {
  const config = await loadConfig('test/fixtures/config.json');
  const results = await diagnose({ version: 1, connectors: { broken: config.connectors.broken!, crash: { domain: 'teams', command: 'node', args: ['crash.mjs'], env: [] }, good: config.connectors['fake-planning']! } }, configDirectory('test/fixtures/config.json'), 2000);
  expect(results[0]?.error).toBeTruthy();
  expect(results[1]?.error).toBeTruthy();
  expect(results[2]?.count).toBe(2);
});

it('rejects polluted stdout and sanitizes displayed text', async () => {
  const { sanitize } = await import('../src/registry.ts');
  const results = await diagnose({ version: 1, connectors: { bad: { domain: 'teams', command: 'node', args: ['polluted.mjs'], env: [] } } }, configDirectory('test/fixtures/config.json'), 1000);
  expect(results[0]?.error).toBeTruthy();
  expect(sanitize('\u001b[31mhello\u001b[0m\n')).toBe('hello');
  expect(results[0]?.error).not.toContain('\u001b');
});

it('contains a closed stdin failure and continues with another connector', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'epihub-closed-'));
  const old = process.env.PID_FILE; process.env.PID_FILE = join(dir, 'pid');
  let pid: number | undefined;
  try {
    const config = await loadConfig('test/fixtures/config.json');
    const results = await diagnose({ version: 1, connectors: { closed: { domain: 'teams', command: 'node', args: ['regression.mjs', 'closed'], env: ['PID_FILE'] }, good: config.connectors['fake-planning']! } }, configDirectory('test/fixtures/config.json'), 1000);
    pid = Number(await readFile(join(dir, 'pid'), 'utf8'));
    expect(results[0]?.error).toBeTruthy();
    expect(results[1]?.count).toBe(2);
    expect(() => process.kill(pid!, 0)).toThrow();
  } finally { if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} } if (old === undefined) delete process.env.PID_FILE; else process.env.PID_FILE = old; await rm(dir, { recursive: true, force: true }); }
});

it('does not disclose connector supplied secrets in errors', async () => {
  const old = process.env.FAKE_SECRET;
  process.env.FAKE_SECRET = 'FICTIVE-SECRET-42';
  try {
    const results = await diagnose({ version: 1, connectors: { secret: { domain: 'teams', command: 'node', args: ['regression.mjs', 'secret'], env: ['FAKE_SECRET'] } } }, configDirectory('test/fixtures/config.json'), 1000);
    expect(JSON.stringify(results)).not.toContain('FICTIVE-SECRET-42');
    expect(results[0]?.error).toBe('réponse invalide');
  } finally { if (old === undefined) delete process.env.FAKE_SECRET; else process.env.FAKE_SECRET = old; }
});

it('drains stderr beyond the collection limit', async () => {
  const result = await diagnose({ version: 1, connectors: { flood: { domain: 'teams', command: 'node', args: ['regression.mjs', 'flood'], env: [] } } }, configDirectory('test/fixtures/config.json'), 3000);
  expect(result[0]?.count).toBe(0);
});

it('passes only allowed environment variables to the child', async () => {
  const oldAllowed = process.env.PERMITTED, oldForbidden = process.env.FORBIDDEN;
  process.env.PERMITTED = 'yes'; process.env.FORBIDDEN = 'no';
  try {
    const result = await diagnose({ version: 1, connectors: { env: { domain: 'teams', command: 'node', args: ['regression.mjs', 'environment'], env: ['PERMITTED'] } } }, configDirectory('test/fixtures/config.json'), 2000);
    expect(result[0]?.count).toBe(0);
  } finally { if (oldAllowed === undefined) delete process.env.PERMITTED; else process.env.PERMITTED = oldAllowed; if (oldForbidden === undefined) delete process.env.FORBIDDEN; else process.env.FORBIDDEN = oldForbidden; }
});

it.each(['success', 'hang', 'protocol', 'leader-exit'])('cleans process group on %s and sends SIGTERM', async mode => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'epihub-group-'));
  const previous = process.env.GROUP_DIR;
  process.env.GROUP_DIR = dir;
  let pid: number | undefined;
  try {
    const results = await diagnose({ version: 1, connectors: { group: { domain: 'teams', command: 'node', args: ['group.mjs', mode], env: ['GROUP_DIR'] } } }, configDirectory('test/fixtures/config.json'), 500);
    pid = Number(await readFile(join(dir, 'ready'), 'utf8'));
    if (mode === 'success') expect(results[0]?.count).toBe(0); else expect(results[0]?.error).toBeTruthy();
    expect(await readFile(join(dir, 'term'), 'utf8')).toBe('yes');
    const until = Date.now() + 1000;
    while (Date.now() < until) { try { process.kill(pid, 0); await new Promise(resolve => setTimeout(resolve, 10)); } catch { break; } }
    expect(() => process.kill(pid!, 0)).toThrow();
  } finally {
    if (!pid) { try { pid = Number(await readFile(join(dir, 'ready'), 'utf8')); } catch {} }
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    if (previous === undefined) delete process.env.GROUP_DIR; else process.env.GROUP_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

it('removes DCS, OSC and bidirectional controls across UTF-8 chunks', async () => {
  const { StringDecoder } = await import('node:string_decoder');
  const { sanitize } = await import('../src/registry.ts');
  const input = Buffer.from('début\u001bPdanger\u001b\\\u001b]0;title\u0007\u202esecret\u2069 fin');
  const decoder = new StringDecoder('utf8');
  const split = input.indexOf(Buffer.from('é')) + 1;
  expect(sanitize(decoder.write(input.subarray(0, split)) + decoder.end(input.subarray(split)))).toBe('débutsecret fin');
});
