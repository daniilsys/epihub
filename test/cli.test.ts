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
