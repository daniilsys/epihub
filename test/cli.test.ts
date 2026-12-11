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
    const out = execFileSync("npx", ["--no-install", "epihub", "--help"], { encoding: "utf8" });
    expect(out).toContain("doctor");
  });
});

it('doctor succeeds when every connector succeeds', () => {
  const r = run('doctor', '--config', 'test/fixtures/success.json');
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('fake-planning : 2 outils');
});

it('doctor reports all fixture connectors and exits 1', () => {
  const r = run('doctor', '--config', 'test/fixtures/config.json');
  expect(r.status).toBe(1);
  expect(r.stdout).toContain('fake-planning : 2 outils');
  expect(r.stdout).toContain('fake-crous : 3 outils');
  expect(r.stderr).toContain('broken : erreur :');
  expect(r.stderr).toContain('hang : erreur :');
}, 15_000);

it('rejects invalid doctor arguments', () => {
  expect(run('doctor', '--config').status).toBe(1);
  expect(run('doctor', '--bad').status).toBe(2);
  expect(run('doctor', '--config', '/missing/config.json').status).toBe(1);
});
