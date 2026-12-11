import { test, expect } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('dry run describes installation without writing to HOME', () => {
  const home = mkdtempSync(join(tmpdir(), 'epihub-install-'));
  const result = spawnSync('bash', [resolve('install.sh'), '--dry-run'], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data') }, encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('epiplan');
  expect(existsSync(join(home, 'config'))).toBe(false);
  expect(existsSync(join(home, 'data'))).toBe(false);
});

import { chmodSync, mkdirSync, readFileSync, writeFileSync, readdirSync, symlinkSync, realpathSync } from 'node:fs';
import { loadConfig } from '../../src/config.ts';

function command(cmd: string, args: string[], cwd: string) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'epihub-fixture-'));
  const home = join(root, 'home'); mkdirSync(home);
  const bin = join(root, 'bin'); mkdirSync(bin);
  for (const name of ['npm', 'npx', 'python3']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, name), 0o755);
  }
  symlinkSync(process.execPath, join(bin, 'node'));
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, EPIHUB_NPM: join(bin, 'npm'), EPIHUB_PYTHON: join(bin, 'python3') };
  const repos: Record<string, string> = {};
  for (const [name, key] of [['epiplan','EPIPLAN'], ['my-epitech-mcp','MY_EPITECH_MCP'], ['crousandgo-mcp','CROUSANDGO_MCP']] as const) {
    const dir = join(root, name); mkdirSync(dir);
    command('git', ['init', '-q'], dir);
    command('git', ['config', 'user.email', 'fixture@example.invalid'], dir);
    command('git', ['config', 'user.name', 'Fixture'], dir);
    writeFileSync(join(dir, 'install.sh'), '#!/bin/sh\necho installed > marker\n'); chmodSync(join(dir, 'install.sh'), 0o755);
    command('git', ['add', 'install.sh'], dir);
    command('git', ['commit', '-qm', 'fixture'], dir);
    const hash = command('git', ['rev-parse', 'HEAD'], dir);
    Object.assign(env, { [`EPIHUB_SRC_${key}`]: dir, [`EPIHUB_REV_${key}`]: hash });
    repos[name] = hash;
  }
  return { root, home, env, repos, run: (...args: string[]) => spawnSync('bash', [resolve('install.sh'), ...args], {env, encoding:'utf8'}) };
}

test('installs pinned local repositories and writes a valid configuration, then reuses them', async () => {
  const f = fixture();
  const first = f.run(); expect(first.status).toBe(0);
  const base = join(f.home, 'data/epihub/connectors');
  for (const [name, hash] of Object.entries(f.repos)) expect(command('git', ['rev-parse', 'HEAD'], join(base, name))).toBe(hash);
  for (const name of ['epiplan', 'crousandgo-mcp']) expect(readFileSync(join(base, name, 'marker'), 'utf8')).toBe('installed\n');
  const configPath = join(f.home, 'config/epihub/config.json');
  const config = await loadConfig(configPath);
  expect(Object.keys(config.connectors)).toEqual(['planning', 'intranet', 'crous', 'teams', 'style']);
  expect(config.connectors.teams!.env).toEqual(['TEAMS_EXPECTED_ACCOUNT','TEAMS_EXPECTED_TENANT_ID','TEAMS_ACCOUNT_MRI']);
  const before = readFileSync(configPath, 'utf8');
  expect(before).not.toMatch(/password|token|secret/i);
  const second = f.run(); expect(second.status).toBe(0); expect(second.stdout).toContain('réutilisée');
  expect(readFileSync(configPath, 'utf8')).toBe(before);
  expect(readdirSync(join(f.home, 'config/epihub'))).toEqual(['config.json']);
  expect(first.stdout).toContain('epiplan login'); expect(first.stdout).toContain('crousandgo login');
});

test('preserves existing configuration and reuses an explicitly supplied connector', () => {
  const f = fixture();
  const dir = join(f.home, 'config/epihub'); mkdirSync(dir, {recursive:true});
  writeFileSync(join(dir, 'config.json'), '{"existing":true}\n');
  const existing = join(f.root, 'epiplan');
  const result = f.run('--only', 'epiplan,teams', '--existing', `epiplan=${existing}`);
  expect(result.status).toBe(0); expect(result.stdout).toContain('config.json.new');
  expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe('{"existing":true}\n');
  expect(existsSync(join(existing, 'marker'))).toBe(false);
  expect(existsSync(join(f.home, 'data/epihub/connectors/epiplan'))).toBe(false);
  expect(Object.keys(JSON.parse(readFileSync(join(dir, 'config.json.new'), 'utf8')).connectors)).toEqual(['planning','teams']);
});

test('reports missing prerequisites in French', () => {
  const f = fixture(); Object.assign(f.env, {EPIHUB_PYTHON: join(f.root, 'absent')});
  const result = f.run(); expect(result.status).toBe(1); expect(result.stderr).toContain('Prérequis absent');
  expect(existsSync(join(f.home, 'data'))).toBe(false);
});

test('detects an existing installation through a chain of symlinks', () => {
  const f = fixture();
  const repo = join(f.root, 'epiplan');
  const target = join(repo, 'epiplan'); writeFileSync(target, '#!/bin/sh\nexit 0\n'); chmodSync(target, 0o755);
  symlinkSync(target, join(f.root, 'alias'));
  symlinkSync(join(f.root, 'alias'), join(f.root, 'bin/epiplan'));
  const result = f.run('--only', 'epiplan');
  expect(result.status).toBe(0); expect(result.stdout).toContain('installation existante réutilisée');
  expect(existsSync(join(repo, 'marker'))).toBe(false);
  expect(JSON.parse(readFileSync(join(f.home, 'config/epihub/config.json'), 'utf8')).connectors.planning.args[0]).toBe(join(realpathSync(repo), 'server.py'));
});
