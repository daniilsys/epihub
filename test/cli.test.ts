import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const run = (...args: string[]) =>
  spawnSync(process.execPath, ["src/cli.ts", ...args], { encoding: "utf8" });

describe("cli", () => {
  it("prints usage with --help and exits 0", () => {
    const r = run("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage : epihub");
  });

  it("rejects an unknown command with exit code 2", () => {
    const r = run("nimportequoi");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Commande inconnue : nimportequoi");
  });

  it("runs through the npm bin name", () => {
    const out = execFileSync("npx", ["--no-install", "epihub", "--help"], { encoding: "utf8", timeout: 5000, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, npm_config_offline: "true", npm_config_cache: "/tmp/epihub-npm-test-cache" } });
    expect(out).toContain("doctor");
  });
});

it('doctor succeeds when every connector succeeds', () => {
  const r = run('doctor', '--config', 'test/fixtures/success.json');
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('fake-planning : 2 outils');
});

it('doctor reports all fixture connectors and exits 1', () => {
  const r = spawnSync(process.execPath, ['src/cli.ts', 'doctor', '--config', 'test/fixtures/config.json'], { encoding: 'utf8', env: { ...process.env, EPIHUB_TEST_TIMEOUT_MS: '300' }, timeout: 5000 });
  expect(r.status).toBe(1);
  expect(r.stdout).toContain('fake-planning : 2 outils');
  expect(r.stdout).toContain('fake-crous : 3 outils');
  expect(r.stderr).toContain('broken : erreur :');
  expect(r.stderr).toContain('hang : erreur : délai dépassé (300 ms)');
}, 15_000);

it('rejects invalid doctor arguments', () => {
  expect(run('doctor', '--config').status).toBe(1);
  expect(run('doctor', '--bad').status).toBe(2);
  expect(run('doctor', '--config', '/missing/config.json').status).toBe(1);
});

it('prints results in configuration order even when connectors finish in reverse', async () => {
  const { mkdtempSync, writeFileSync, openSync, closeSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'epihub-order-'));
  const config = join(dir, 'config.json'), output = join(dir, 'output');
  const fixture = resolve('test/fixtures/regression.mjs');
  try {
    writeFileSync(config, JSON.stringify({ version: 1, connectors: { slow: { domain: 'teams', command: 'node', args: [fixture, 'delayed'], env: ['ORDER_DIR'] }, fast: { domain: 'teams', command: 'node', args: [fixture, 'secret'], env: ['ORDER_DIR'] } } }));
    const fd = openSync(output, 'w');
    try { expect(spawnSync(process.execPath, ['src/cli.ts', 'doctor', '--config', config], { stdio: ['ignore', fd, fd], timeout: 5000, env: { ...process.env, ORDER_DIR: dir } }).status).toBe(1); } finally { closeSync(fd); }
    const text = readFileSync(output, 'utf8');
    expect(text.indexOf('slow : 0 outils')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('fast : erreur :')).toBeGreaterThan(text.indexOf('slow : 0 outils'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('never prints connector secrets on either output stream', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'epihub-secret-'));
  try {
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ version: 1, connectors: { secret: { domain: 'teams', command: 'node', args: [resolve('test/fixtures/regression.mjs'), 'secret'], env: ['FAKE_SECRET'] } } }));
    const r = spawnSync(process.execPath, ['src/cli.ts', 'doctor', '--config', path], { encoding: 'utf8', env: { ...process.env, FAKE_SECRET: 'FICTIVE-SECRET-42' }, timeout: 5000 });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain('FICTIVE-SECRET-42');
    expect(r.stderr).toContain('secret : erreur : réponse invalide');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
