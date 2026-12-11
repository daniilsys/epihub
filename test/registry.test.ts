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

it.each(['success', 'hang'])('terminates the process group including grandchildren after %s', async mode => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'epihub-pid-'));
  const old = process.env.PID_FILE;
  process.env.PID_FILE = join(dir, 'pid');
  try {
    await diagnose({ version: 1, connectors: { child: { domain: 'teams', command: 'node', args: ['spawns-grandchild.mjs', mode], env: ['PID_FILE'] } } }, configDirectory('test/fixtures/config.json'), 500);
    const pid = Number(await readFile(process.env.PID_FILE, 'utf8'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(() => process.kill(pid, 0)).toThrow();
  } finally { if (old === undefined) delete process.env.PID_FILE; else process.env.PID_FILE = old; await rm(dir, { recursive: true, force: true }); }
});
