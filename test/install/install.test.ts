import { test, expect } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

test('dry run describes installation without writing to HOME', () => {
  const home = mkdtempSync(join(tmpdir(), 'epihub-install-'));
  const result = spawnSync('bash', [resolve('install.sh'), '--dry-run'], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data') }, encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('epiplan');
  expect(existsSync(join(home, 'config'))).toBe(false);
  expect(existsSync(join(home, 'data'))).toBe(false);
});

import { chmodSync, mkdirSync, readFileSync, writeFileSync, readdirSync, symlinkSync, realpathSync, statSync, unlinkSync } from 'node:fs';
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
    mkdirSync(join(dir, 'src')); writeFileSync(join(dir, 'src/server.ts'), '// fixture\n'); writeFileSync(join(dir, 'server.py'), '# fixture\n');
    writeFileSync(join(dir, 'install.sh'), '#!/bin/sh\nif [ -f "$HOME/fail-once" ]; then rm "$HOME/fail-once"; exit 1; fi\nmkdir -p .venv/bin\ntouch .venv/bin/python .venv/bin/crousandgo-mcp\necho installed > marker\n'); chmodSync(join(dir, 'install.sh'), 0o755);
    command('git', ['add', '.'], dir);
    command('git', ['commit', '-qm', 'fixture'], dir);
    const hash = command('git', ['rev-parse', 'HEAD'], dir);
    writeFileSync(join(dir, 'later'), 'newer'); command('git', ['add', 'later'], dir); command('git', ['commit', '-qm', 'later'], dir);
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
  expect(first.stdout).toContain('epiplan login'); expect(first.stdout).toContain('/.venv/bin/crousandgo login');
});

test('preserves existing configuration and reuses an explicitly supplied connector', () => {
  const f = fixture();
  const dir = join(f.home, 'config/epihub'); mkdirSync(dir, {recursive:true});
  writeFileSync(join(dir, 'config.json'), '{"existing":true}\n');
  const existing = join(f.root, 'epiplan'); mkdirSync(join(existing, '.venv/bin'), {recursive:true}); writeFileSync(join(existing, '.venv/bin/python'), '');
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

test('falls back to a newer python3.x when python3 is too old', () => {
  const f = fixture(); delete (f.env as Record<string, string | undefined>).EPIHUB_PYTHON;
  writeFileSync(join(f.root, 'bin/python3'), '#!/bin/sh\nexit 1\n');
  writeFileSync(join(f.root, 'bin/python3.12'), '#!/bin/sh\nexit 0\n'); chmodSync(join(f.root, 'bin/python3.12'), 0o755);
  const result = f.run(); expect(result.stderr).not.toContain('Python 3.10 ou plus est requis'); expect(result.status).toBe(0);
});

function shellQuote(value: string) {
  return spawnSync('bash', ['-c', 'printf %q "$1"', '_', value], {encoding:'utf8'}).stdout;
}

test('prints exact login commands with the installed connector paths', () => {
  const f = fixture(); const result = f.run(); expect(result.status).toBe(0);
  const base = join(f.home, 'data/epihub/connectors');
  expect(result.stdout).toContain(`- epiplan : lancez ${shellQuote(join(base, 'epiplan/bin/epiplan'))} login.`);
  expect(result.stdout).toContain(`- my-epitech-mcp : lancez cd ${shellQuote(join(base, 'my-epitech-mcp'))} && node src/cli.ts login --browser`);
  expect(result.stdout).toContain(`puis lancez ${shellQuote(join(base, 'crousandgo-mcp/.venv/bin/crousandgo'))} login.`);
});

test('escapes special characters in login commands for an existing installation', () => {
  const f = fixture();
  const existing = join(f.root, 'my epitech $HOME "q"'); mkdirSync(join(existing, 'src'), {recursive:true}); writeFileSync(join(existing, 'src/server.ts'), '');
  const result = f.run('--only', 'my-epitech-mcp', '--existing', `my-epitech-mcp=${existing}`); expect(result.status).toBe(0);
  const quoted = shellQuote(realpathSync(existing)); expect(quoted).not.toBe(realpathSync(existing));
  expect(result.stdout).toContain(`lancez cd ${quoted} && node src/cli.ts login --browser`);
  const cd = spawnSync('bash', ['-c', `cd ${quoted} && pwd -P`], {encoding:'utf8'});
  expect(cd.stdout.trim()).toBe(realpathSync(existing));
});

test('prints login steps only for selected connectors', () => {
  const f = fixture(); const result = f.run('--only', 'style'); expect(result.status).toBe(0);
  expect(result.stdout).toContain('- Coding style :');
  for (const line of ['- epiplan :', '- my-epitech-mcp :', '- Crous :', '- Teams :']) expect(result.stdout).not.toContain(line);
});

test('detects an existing installation through a chain of symlinks', () => {
  const f = fixture();
  const repo = join(f.root, 'epiplan');
  mkdirSync(join(repo, '.venv/bin'), {recursive:true}); writeFileSync(join(repo, '.venv/bin/python'), '');
  const target = join(repo, 'epiplan'); writeFileSync(target, '#!/bin/sh\nexit 0\n'); chmodSync(target, 0o755);
  symlinkSync(target, join(f.root, 'alias'));
  symlinkSync(join(f.root, 'alias'), join(f.root, 'bin/epiplan'));
  const result = f.run('--only', 'epiplan');
  expect(result.status).toBe(0); expect(result.stdout).toContain('installation existante réutilisée');
  expect(existsSync(join(repo, 'marker'))).toBe(false);
  expect(JSON.parse(readFileSync(join(f.home, 'config/epihub/config.json'), 'utf8')).connectors.planning.args[0]).toBe(join(realpathSync(repo), 'server.py'));
});


test('retries an interrupted installer from scratch', () => {
  const f = fixture(); writeFileSync(join(f.home, 'fail-once'), '');
  expect(f.run('--only', 'epiplan').status).toBe(1);
  expect(f.run('--only', 'epiplan').status).toBe(0);
  expect(existsSync(join(f.home, 'data/epihub/connectors/epiplan/marker'))).toBe(true);
});

test('rejects an incomplete explicitly supplied installation', () => {
  const f = fixture(); const result = f.run('--only', 'epiplan', '--existing', `epiplan=${f.root}`);
  expect(result.status).toBe(1); expect(result.stderr).toContain('incomplète');
});

test('ignores a command found inside an unrelated git repository', () => {
  const f = fixture(); const wrapper = join(f.root, 'epiplan/wrapper'); writeFileSync(wrapper, '#!/bin/sh\n'); chmodSync(wrapper, 0o755);
  symlinkSync(wrapper, join(f.root, 'bin/epiplan'));
  const result = f.run('--only', 'epiplan'); expect(result.status).toBe(0);
  expect(result.stderr).toContain('ignorée');
  expect(existsSync(join(f.home, 'data/epihub/connectors/epiplan/marker'))).toBe(true);
});

test('normalizes a relative existing path', () => {
  const f = fixture(); const repo = join(f.root, 'epiplan'); mkdirSync(join(repo, '.venv/bin'), {recursive:true}); writeFileSync(join(repo, '.venv/bin/python'), '');
  const relativePath = relative(process.cwd(), repo);
  const result = f.run('--only', 'epiplan', '--existing', `epiplan=${relativePath}`); expect(result.status).toBe(0);
  const config = JSON.parse(readFileSync(join(f.home, 'config/epihub/config.json'), 'utf8'));
  expect(config.connectors.planning.args[0]).toBe(join(realpathSync(repo), 'server.py'));
});

test('rejects glob patterns in connector lists', () => {
  const f = fixture(); const result = f.run('--only', '*'); expect(result.status).toBe(1); expect(result.stderr).toContain('Connecteur inconnu : *');
});

test('writes configuration with owner-only permissions', () => {
  const f = fixture(); expect(f.run('--only', 'teams').status).toBe(0);
  expect(statSync(join(f.home, 'config/epihub/config.json')).mode & 0o777).toBe(0o600);
});

test('detects the my-epitech executable', () => {
  const f = fixture(); const repo = join(f.root, 'my-epitech-mcp');
  chmodSync(join(repo, 'src/server.ts'), 0o755); symlinkSync(join(repo, 'src/server.ts'), join(f.root, 'bin/my-epitech'));
  const result = f.run('--only', 'my-epitech-mcp'); expect(result.status).toBe(0);
  expect(result.stdout).toContain('installation existante réutilisée');
});

test('dry run never calls npm, git or python overrides', () => {
  const f = fixture(); const fail = join(f.root, 'fail'); writeFileSync(fail, '#!/bin/sh\nexit 99\n'); chmodSync(fail, 0o755);
  for (const name of ['npm','git','python3']) { const p = join(f.root, 'bin', name); if (existsSync(p)) unlinkSync(p); symlinkSync(fail, p); }
  Object.assign(f.env, { EPIHUB_NPM: fail, EPIHUB_PYTHON: fail });
  expect(f.run('--dry-run').status).toBe(0); expect(existsSync(join(f.home, 'data'))).toBe(false);
});
