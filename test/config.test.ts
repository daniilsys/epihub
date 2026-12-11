import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

it('loads default and explicit configuration', async () => {
  const config = await loadConfig('test/fixtures/config.json');
  expect(Object.keys(config.connectors)).toEqual(['fake-planning', 'fake-crous', 'broken', 'hang']);
});

it('rejects missing, invalid and unsupported configuration', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'epihub-config-'));
  try {
    await expect(loadConfig(join(dir, 'missing'))).rejects.toThrow();
    const path = join(dir, 'config.json');
    for (const data of ['{', '{"version":2,"connectors":{}}', '{"version":1,"connectors":{"x":{"domain":"other","command":"node"}}}', '{"version":1,"connectors":{"x":{"domain":"teams","command":3}}}']) {
      await writeFile(path, data);
      await expect(loadConfig(path)).rejects.toThrow();
    }
    await writeFile(path, '{"version":1,"connectors":{}}');
    expect((await loadConfig(path)).connectors).toEqual({});
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('launchSpec filters environment and resolves paths', async () => {
  const { launchSpec } = await import('../src/config.ts');
  expect(launchSpec({ domain: 'teams', command: './server', args: [], cwd: 'work', env: ['EXTRA', 'ABSENT'] }, '/tmp/config', { PATH: '/bin', HOME: '/home', EXTRA: 'ok', SECRET: 'no' })).toEqual({ command: '/tmp/config/server', args: [], cwd: '/tmp/config/work', env: { PATH: '/bin', HOME: '/home', EXTRA: 'ok' } });
  expect(launchSpec({ domain: 'teams', command: 'node', args: [], env: [] }, '/tmp/config', {}).command).toBe('node');
});

it('loads the default configuration path', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'epihub-home-'));
  const old = process.env.HOME;
  const oldXdg = process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_CONFIG_HOME; // CI runners set it; this test covers the HOME fallback.
  try {
    await mkdir(join(dir, '.config', 'epihub'), { recursive: true });
    await writeFile(join(dir, '.config', 'epihub', 'config.json'), '{"version":1,"connectors":{}}');
    process.env.HOME = dir;
    expect((await loadConfig()).connectors).toEqual({});
  } finally { if (old === undefined) delete process.env.HOME; else process.env.HOME = old; if (oldXdg !== undefined) process.env.XDG_CONFIG_HOME = oldXdg; await rm(dir, { recursive: true, force: true }); }
});

it('rejects invalid connector names and validates setEnv', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'epihub-schema-'));
  const path = join(dir, 'config.json');
  try {
    for (const name of ['z__x', '10', 'A', 'a b']) {
      await writeFile(path, JSON.stringify({ version: 1, connectors: { [name]: { domain: 'teams', command: 'node' } } }));
      await expect(loadConfig(path)).rejects.toThrow();
    }
    for (const setEnv of [{ PATH: 'x' }, { HOME: 'x' }, { lower: 'x' }, { OK: 'x'.repeat(1025) }]) {
      await writeFile(path, JSON.stringify({ version: 1, connectors: { valid: { domain: 'teams', command: 'node', setEnv } } }));
      await expect(loadConfig(path)).rejects.toThrow();
    }
    await writeFile(path, JSON.stringify({ version: 1, connectors: { valid: { domain: 'teams', command: 'node', env: ['EXTRA'], setEnv: { EXTRA: 'constant' } } } }));
    const { launchSpec } = await import('../src/config.ts');
    expect(launchSpec((await loadConfig(path)).connectors.valid!, dir, { EXTRA: 'old' }).env.EXTRA).toBe('constant');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
