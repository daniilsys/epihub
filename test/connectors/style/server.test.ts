import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../../src/config.ts";
import { registry } from "../../../src/policy/registry.ts";
import { createStyleMcpServer } from "../../../src/connectors/style/server.ts";

function makeTempDir(prefix: string): string {
  // Resolve symlinks (macOS /var -> /private/var) so cwd checks compare real paths.
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function writeExecutable(dir: string, name: string, scriptBody: string): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, `#!/bin/sh\n${scriptBody}\n`, "utf8");
  chmodSync(filePath, 0o755);
  return filePath;
}

function writeCheckingEpiclang(dir: string, body: string): string {
  const prologue = [
    'has_c=0; has_o=0; prev=""',
    'for arg in "$@"; do',
    '  if [ "$arg" = "-c" ]; then has_c=1; fi',
    '  if [ "$prev" = "-o" ] && [ "$arg" = "/dev/null" ]; then has_o=1; fi',
    '  prev="$arg"',
    "done",
    'if [ "$has_c" -ne 1 ] || [ "$has_o" -ne 1 ]; then',
    '  echo "missing -c or -o /dev/null" >&2',
    "  exit 2",
    "fi",
  ].join("\n");
  return writeExecutable(dir, "epiclang", `${prologue}\n${body}`);
}

function writeCheckingBananaRepo(dir: string, expectedCwd: string, body: string): string {
  const prologue = [
    `if [ "$(pwd -P)" != "${expectedCwd}" ]; then`,
    '  echo "unexpected cwd: $(pwd -P)" >&2',
    "  exit 2",
    "fi",
  ].join("\n");
  return writeExecutable(dir, "banana-check-repo", `${prologue}\n${body}`);
}

function snapshotTree(root: string): Array<{ rel: string; kind: string; content?: string }> {
  const entries: Array<{ rel: string; kind: string; content?: string }> = [];
  function walk(current: string, prefix: string): void {
    const names = readdirSync(current).sort();
    for (const name of names) {
      const full = join(current, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        entries.push({ rel, kind: "symlink" });
      } else if (st.isDirectory()) {
        entries.push({ rel, kind: "dir" });
        walk(full, rel);
      } else {
        entries.push({ rel, kind: "file", content: readFileSync(full, "utf8") });
      }
    }
  }
  walk(root, "");
  return entries;
}

async function connectInMemory(
  options: Parameters<typeof createStyleMcpServer>[0],
  cleanups: Array<() => Promise<void>>,
): Promise<Client> {
  const server = createStyleMcpServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "style-test-client", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
  return JSON.parse(text) as Record<string, unknown>;
}

function expectInstallInstructions(instructions: unknown): void {
  const text = String(instructions);
  expect(text).toContain("epiclang");
  expect(text).toContain("ppa:epitech/ppa");
  expect(text).toContain("Docker");
  expect(text).toContain("Epitech");
}

describe("epihub-style-mcp server", () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("registers style domain in config and all style tools as read in policy registry", async () => {
    const dir = makeTempDir("epihub-style-cfg-");
    tempDirs.push(dir);
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        connectors: {
          style: {
            domain: "style",
            command: "node",
            args: ["src/connectors/style/server.ts"],
          },
        },
      }),
      "utf8",
    );
    const loaded = await loadConfig(cfgPath);
    expect(loaded.connectors.style?.domain).toBe("style");

    expect(registry["style/style_status"]).toBe("read");
    expect(registry["style/style_check_repo"]).toBe("read");
    expect(registry["style/style_check_code"]).toBe("read");
  });

  it("reports installed status using plugin probe and gives instructions without personal paths", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    tempDirs.push(binDir, pluginDir);

    writeCheckingEpiclang(binDir, "exit 0");

    const clientMissing = await connectInMemory(
      {
        env: { PATH: binDir, HOME: "/Users/fictive_student" },
        pluginSearchPaths: [pluginDir],
      },
      cleanups,
    );

    const status = parseToolJson(
      await clientMissing.callTool({ name: "style_status", arguments: {} }),
    );
    expect(status.ready).toBe(false);
    expect(status.installed).toEqual({
      epiclang: true,
      plugin: false,
      bananaCheckRepo: false,
    });
    expect(status.missing).toEqual(["epiclang-plugin-banana.so", "banana-check-repo"]);
    expectInstallInstructions(status.instructions);
    expect(JSON.stringify(status)).not.toContain("/Users/fictive_student");
  });

  it("probes whether epiclang actually loads the Banana plugin and caches the probe", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    const countDir = makeTempDir("epihub-style-cnt-");
    tempDirs.push(binDir, pluginDir, repoDir, countDir);

    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    mkdirSync(join(repoDir, "src"));
    writeFileSync(join(repoDir, "src", "main.c"), "int main(void) { return 0; }\n", "utf8");

    // Fake epiclang that does NOT emit any [Banana] diagnostic
    writeCheckingEpiclang(binDir, "exit 0");

    const clientUnloaded = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, pluginSearchPaths: [pluginDir] },
      cleanups,
    );

    const statusUnloaded = parseToolJson(
      await clientUnloaded.callTool({ name: "style_status", arguments: {} }),
    );
    expect(statusUnloaded.ready).toBe(false);
    expect(statusUnloaded.installed).toEqual({
      epiclang: true,
      plugin: false,
      bananaCheckRepo: false,
    });
    expect(statusUnloaded.missing).toContain("plug-in Banana non chargé par epiclang");
    expectInstallInstructions(statusUnloaded.instructions);

    const codeUnloaded = parseToolJson(
      await clientUnloaded.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(codeUnloaded.status).toBe("not_installed");
    expect(codeUnloaded.missing).toContain("plug-in Banana non chargé par epiclang");
    expectInstallInstructions(codeUnloaded.instructions);

    // Now fake epiclang that DOES emit [Banana] on probe, and track probe count
    writeCheckingEpiclang(
      binDir,
      [
        `echo "call" >> "${countDir}/calls"`,
        'for a in "$@"; do',
        '  case "$a" in *probe*) echo "probe.c:1:81: warning: [Banana] [Minor] line too long (C-F3)" >&2 ;; esac',
        "done",
        "exit 0",
      ].join("\n"),
    );

    const clientLoaded = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, pluginSearchPaths: [pluginDir] },
      cleanups,
    );

    const status1 = parseToolJson(
      await clientLoaded.callTool({ name: "style_status", arguments: {} }),
    );
    expect(status1.installed).toEqual({
      epiclang: true,
      plugin: true,
      bananaCheckRepo: false,
    });

    const code1 = parseToolJson(
      await clientLoaded.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(code1.status).toBe("ok");
    expect(code1.violations).toEqual([]);

    // Probe ran once (cached), then 1 call for src/main.c => 2 total calls
    const calls = readFileSync(join(countDir, "calls"), "utf8").trim().split("\n");
    expect(calls).toHaveLength(2);
  });

  it("checks repo with no violations, C-O1/C-O4 violations, and rejects invalid exit-1 without Banana output (B1)", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const repoDir = makeTempDir("epihub-style-repo-");
    tempDirs.push(binDir, repoDir);

    writeFileSync(join(repoDir, "Makefile"), "all:\n", "utf8");
    const before = snapshotTree(repoDir);

    writeCheckingBananaRepo(
      binDir,
      repoDir,
      'echo "Checking delivery files in ."\nexit 0',
    );

    const client = await connectInMemory(
      {
        env: { PATH: binDir, HOME: "/tmp" },
        pluginSearchPaths: [],
      },
      cleanups,
    );

    const cleanRes = parseToolJson(
      await client.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    expect(cleanRes.status).toBe("ok");
    expect(cleanRes.violations).toEqual([]);
    expect(cleanRes.summary).toEqual({ Fatal: 0, Major: 0, Minor: 0, Info: 0, total: 0 });
    expect(snapshotTree(repoDir)).toEqual(before);

    writeCheckingBananaRepo(
      binDir,
      repoDir,
      [
        'echo "Checking delivery files in ."',
        'echo "./mon_binaire: [Banana] [Major] unwanted binary file (C-O1)"',
        'echo "./src/main.c~: [Banana] [Minor] backup file (C-O4)"',
        "exit 1",
      ].join("\n"),
    );

    const dirtyRes = parseToolJson(
      await client.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    expect(dirtyRes.status).toBe("ok");
    expect(dirtyRes.violations).toEqual([
      {
        file: "mon_binaire",
        severity: "Major",
        message: "unwanted binary file",
        rule: "C-O1",
      },
      {
        file: "src/main.c~",
        severity: "Minor",
        message: "backup file",
        rule: "C-O4",
      },
    ]);
    expect(dirtyRes.summary).toEqual({ Fatal: 0, Major: 1, Minor: 1, Info: 0, total: 2 });
    expect(snapshotTree(repoDir)).toEqual(before);

    // B1: exit 1 with an error message and NO recognized Banana line => status: "error"
    writeCheckingBananaRepo(
      binDir,
      repoDir,
      'echo "fatal: internal script crash" >&2\nexit 1',
    );
    const fakeOkRes = parseToolJson(
      await client.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    expect(fakeOkRes.status).toBe("error");
    expect(String(fakeOkRes.message)).not.toContain("internal script crash");
  });

  it("returns non installé with full instructions when banana-check-repo or epiclang is missing", async () => {
    const emptyBin = makeTempDir("epihub-style-empty-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    tempDirs.push(emptyBin, pluginDir, repoDir);

    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    mkdirSync(join(repoDir, "src"));
    writeFileSync(join(repoDir, "src", "main.c"), "int main(void) { return 0; }\n", "utf8");

    const client = await connectInMemory(
      { env: { PATH: emptyBin, HOME: "/tmp" }, pluginSearchPaths: [pluginDir] },
      cleanups,
    );

    const repoMissingRes = await client.callTool({
      name: "style_check_repo",
      arguments: { path: repoDir },
    });
    expect(repoMissingRes.isError).not.toBe(true);
    const repoPayload = parseToolJson(repoMissingRes);
    expect(repoPayload.status).toBe("not_installed");
    expect(String(repoPayload.message)).toContain("non installé");
    expect(repoPayload.missing).toEqual(["banana-check-repo"]);
    expectInstallInstructions(repoPayload.instructions);

    const epiclangMissingRes = await client.callTool({
      name: "style_check_code",
      arguments: { path: repoDir },
    });
    expect(epiclangMissingRes.isError).not.toBe(true);
    const codePayload = parseToolJson(epiclangMissingRes);
    expect(codePayload.status).toBe("not_installed");
    expect(String(codePayload.message)).toContain("non installé");
    expect(codePayload.missing).toContain("epiclang");
    expectInstallInstructions(codePayload.instructions);
  });

  it("marks compilation failures as incomplete with filesFailed and keeps found violations (B1, C2)", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    tempDirs.push(binDir, pluginDir, repoDir);

    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    mkdirSync(join(repoDir, "src"));
    writeFileSync(join(repoDir, "src", "a.c"), "int a(void) { return 0; }\n", "utf8");
    writeFileSync(join(repoDir, "src", "b.c"), '#include "missing.h"\n', "utf8");

    writeCheckingEpiclang(
      binDir,
      [
        'for a in "$@"; do',
        '  case "$a" in',
        '    *probe*) echo "probe.c:1:81: warning: [Banana] [Minor] line too long (C-F3)" >&2; exit 0 ;;',
        '    *b.c) echo "src/b.c:1:10: fatal error: \'missing.h\' file not found" >&2; echo "src/b.c:2:1: warning: [Banana] [Info] trailing (C-G3)" >&2; exit 1 ;;',
        "  esac",
        "done",
        "exit 0",
      ].join("\n"),
    );

    const client = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, pluginSearchPaths: [pluginDir] },
      cleanups,
    );

    const res = parseToolJson(
      await client.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(res.status).toBe("incomplete");
    expect(res.filesChecked).toBe(2);
    expect(res.filesFailed).toBe(1);
    expect(res.failedFiles).toEqual([{ file: "src/b.c", reason: "échec de compilation" }]);
    expect(res.violations).toEqual([
      {
        file: "src/b.c",
        line: 2,
        column: 1,
        severity: "Info",
        message: "trailing",
        rule: "C-G3",
      },
    ]);
  });

  it("refuses include/ or file symlinks pointing outside repo (B3)", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    const outsideDir = makeTempDir("epihub-style-out-");
    tempDirs.push(binDir, pluginDir, repoDir, outsideDir);

    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    writeCheckingEpiclang(
      binDir,
      'echo "probe.c:1:81: warning: [Banana] [Minor] line too long (C-F3)" >&2; exit 0',
    );
    symlinkSync(outsideDir, join(repoDir, "include"));
    writeFileSync(join(repoDir, "main.c"), "int main(void) { return 0; }\n", "utf8");

    const client = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, pluginSearchPaths: [pluginDir] },
      cleanups,
    );

    const resInclude = parseToolJson(
      await client.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(resInclude.status).toBe("error");
    expect(String(resInclude.message)).toContain("hors du dépôt");

    rmSync(join(repoDir, "include"));
    writeFileSync(join(outsideDir, "secret.c"), "int d;\n", "utf8");
    symlinkSync(join(outsideDir, "secret.c"), join(repoDir, "escape.c"));

    const resFile = parseToolJson(
      await client.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(resFile.status).toBe("error");
    expect(String(resFile.message)).toContain("hors du dépôt");
  });

  it("ignores relative PATH entries, prefixes ./ for dash-leading filenames, filters env, and leaves repo unchanged (B4, C3)", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const relBinDir = makeTempDir("epihub-style-relbin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    const logDir = makeTempDir("epihub-style-log-");
    tempDirs.push(binDir, relBinDir, pluginDir, repoDir, logDir);

    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    mkdirSync(join(repoDir, "src"));
    mkdirSync(join(repoDir, ".git"));
    mkdirSync(join(repoDir, "tests"));
    mkdirSync(join(repoDir, "bonus"));
    writeFileSync(join(repoDir, "src", "-demo.c"), "int main(void) { return 0; }\n", "utf8");
    writeFileSync(join(repoDir, ".git", "ignored.c"), "int a;\n", "utf8");
    writeFileSync(join(repoDir, "tests", "test_a.c"), "int b;\n", "utf8");
    writeFileSync(join(repoDir, "bonus", "extra.c"), "int c;\n", "utf8");

    // Trap executable in a relative PATH entry: must be ignored
    writeExecutable(relBinDir, "epiclang", "echo RELATIVE_TRAP; exit 9");

    const before = snapshotTree(repoDir);

    writeCheckingEpiclang(
      binDir,
      [
        `echo "$*" >> "${logDir}/args.log"`,
        `echo "$PATH" >> "${logDir}/path.log"`,
        `if [ -n "$SUPER_SECRET" ]; then echo "LEAKED" >> "${logDir}/env.log"; fi`,
        'for a in "$@"; do',
        '  case "$a" in',
        '    *probe*) echo "probe.c:1:81: warning: [Banana] [Minor] line too long (C-F3)" >&2; exit 0 ;;',
        '    ./src/-demo.c) echo "src/-demo.c:4:12: warning: [Banana] [Major] too many arguments (C-F5)" >&2; echo "src/-demo.c:9:1: note: clang note ignored" >&2; exit 0 ;;',
        "  esac",
        "done",
        "exit 0",
      ].join("\n"),
    );

    const client = await connectInMemory(
      {
        env: {
          PATH: `.:relative/bin::${binDir}`,
          HOME: "/tmp",
          SUPER_SECRET: "DO-NOT-PASS",
        },
        pluginSearchPaths: [pluginDir],
      },
      cleanups,
    );

    const res = parseToolJson(
      await client.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(res.status).toBe("ok");
    expect(res.filesChecked).toBe(1);
    expect(res.filesFailed).toBe(0);
    expect(res.violations).toEqual([
      {
        file: "src/-demo.c",
        line: 4,
        column: 12,
        severity: "Major",
        message: "too many arguments",
        rule: "C-F5",
      },
    ]);
    expect(res.summary).toEqual({ Fatal: 0, Major: 1, Minor: 0, Info: 0, total: 1 });
    expect(res.otherDiagnosticsCount).toBe(1);
    expect(snapshotTree(repoDir)).toEqual(before);

    const argsLog = readFileSync(join(logDir, "args.log"), "utf8");
    expect(argsLog).toContain("./src/-demo.c");
    expect(argsLog).not.toContain("ignored.c");
    expect(argsLog).not.toContain("test_a.c");
    expect(argsLog).not.toContain("extra.c");
    expect(argsLog).not.toContain("escape.c");

    const childPathLog = readFileSync(join(logDir, "path.log"), "utf8");
    expect(childPathLog).not.toContain("relative/bin");
    expect(() => readFileSync(join(logDir, "env.log"), "utf8")).toThrow();
  });

  it("kills process group (including SIGTERM-ignoring and grandchild processes) and enforces global budgets (B5)", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    const pidDir = makeTempDir("epihub-style-pid-");
    tempDirs.push(binDir, pluginDir, repoDir, pidDir);

    // 1. Process ignoring SIGTERM + spawning a grandchild
    writeExecutable(
      binDir,
      "banana-check-repo",
      `exec "${process.execPath}" -e '
        const { spawn } = require("node:child_process");
        const { writeFileSync } = require("node:fs");
        process.on("SIGTERM", () => {});
        const child = spawn("${process.execPath}", ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore" });
        writeFileSync("${pidDir}/grandchild.pid", String(child.pid));
        setTimeout(() => {}, 10000);
      '`,
    );

    const timeoutClient = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, repoTimeoutMs: 500 },
      cleanups,
    );
    const start = Date.now();
    const timeoutRes = parseToolJson(
      await timeoutClient.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(2000);
    expect(timeoutRes.status).toBe("incomplete");
    expect(timeoutRes.timedOut).toBe(true);

    const grandchildPid = Number(readFileSync(join(pidDir, "grandchild.pid"), "utf8"));
    await new Promise((r) => setTimeout(r, 50));
    expect(() => process.kill(grandchildPid, 0)).toThrow();

    // 2. Cumulative output budget across multiple files in style_check_code
    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    writeFileSync(join(repoDir, "a.c"), "int a(void) { return 0; }\n", "utf8");
    writeFileSync(join(repoDir, "b.c"), "int b(void) { return 0; }\n", "utf8");
    writeFileSync(join(repoDir, "c.c"), "int c(void) { return 0; }\n", "utf8");

    writeCheckingEpiclang(
      binDir,
      `exec "${process.execPath}" -e '
        if (process.argv.slice(1).some(a => a.includes("probe"))) {
          process.stderr.write("probe.c:1:81: warning: [Banana] [Minor] line too long (C-F3)\\n");
          process.exit(0);
        }
        process.stderr.write("X".repeat(200) + "\\n");
        process.exit(0);
      ' -- "$@"`,
    );

    const budgetClient = await connectInMemory(
      {
        env: { PATH: binDir, HOME: "/tmp" },
        pluginSearchPaths: [pluginDir],
        maxOutputBytes: 350,
      },
      cleanups,
    );
    const budgetRes = parseToolJson(
      await budgetClient.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(budgetRes.status).toBe("incomplete");
    expect(budgetRes.outputTruncated).toBe(true);
  });

  it("works end-to-end over stdio transport with fictive PATH and exact style_check_repo response (S1)", async () => {
    const binDir = makeTempDir("epihub-style-stdio-bin-");
    const repoDir = makeTempDir("epihub-style-stdio-repo-");
    tempDirs.push(binDir, repoDir);

    writeCheckingBananaRepo(
      binDir,
      repoDir,
      'echo "./bin_file: [Banana] [Major] unwanted binary file (C-O1)"\nexit 1',
    );

    const client = new Client({ name: "stdio-e2e-client", version: "0.1.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("src/connectors/style/server.ts")],
      env: {
        PATH: binDir,
        HOME: process.env.HOME ?? "/tmp",
      },
      stderr: "pipe",
    });
    await client.connect(transport);
    cleanups.push(async () => {
      await client.close();
    });

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "style_check_code",
      "style_check_repo",
      "style_status",
    ]);
    for (const tool of listed.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }

    const repoRes = parseToolJson(
      await client.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    expect(repoRes).toEqual({
      status: "ok",
      violations: [
        {
          file: "bin_file",
          severity: "Major",
          message: "unwanted binary file",
          rule: "C-O1",
        },
      ],
      summary: {
        Fatal: 0,
        Major: 1,
        Minor: 0,
        Info: 0,
        total: 1,
      },
    });
  });
});
