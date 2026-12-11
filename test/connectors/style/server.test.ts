import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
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
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeExecutable(dir: string, name: string, scriptBody: string): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, `#!/bin/sh\n${scriptBody}\n`, "utf8");
  chmodSync(filePath, 0o755);
  return filePath;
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

  it("reports installed status accurately and gives instructions without personal paths when missing", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    tempDirs.push(binDir, pluginDir);

    writeExecutable(binDir, "epiclang", "exit 0");

    const client = await connectInMemory(
      {
        env: { PATH: binDir, HOME: "/Users/fictive_student" },
        pluginSearchPaths: [pluginDir],
      },
      cleanups,
    );

    const status = parseToolJson(await client.callTool({ name: "style_status", arguments: {} }));
    expect(status.ready).toBe(false);
    expect(status.installed).toEqual({
      epiclang: true,
      plugin: false,
      bananaCheckRepo: false,
    });
    expect(status.missing).toEqual(["epiclang-plugin-banana.so", "banana-check-repo"]);
    expect(String(status.instructions)).toContain("ppa:epitech/ppa");
    expect(JSON.stringify(status)).not.toContain("/Users/fictive_student");
  });

  it("checks repo with no violations and with C-O1 / C-O4 violations, leaving repo untouched", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const repoDir = makeTempDir("epihub-style-repo-");
    tempDirs.push(binDir, repoDir);

    writeFileSync(join(repoDir, "Makefile"), "all:\n", "utf8");
    const before = snapshotTree(repoDir);

    writeExecutable(
      binDir,
      "banana-check-repo",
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

    writeExecutable(
      binDir,
      "banana-check-repo",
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
        file: "./mon_binaire",
        severity: "Major",
        message: "unwanted binary file",
        rule: "C-O1",
      },
      {
        file: "./src/main.c~",
        severity: "Minor",
        message: "backup file",
        rule: "C-O4",
      },
    ]);
    expect(dirtyRes.summary).toEqual({ Fatal: 0, Major: 1, Minor: 1, Info: 0, total: 2 });
    expect(snapshotTree(repoDir)).toEqual(before);
  });

  it("returns non installé without crashing when banana-check-repo or plugin is missing", async () => {
    const emptyBin = makeTempDir("epihub-style-empty-");
    const binWithEpiclang = makeTempDir("epihub-style-epiclang-");
    const emptyPluginDir = makeTempDir("epihub-style-noplug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    tempDirs.push(emptyBin, binWithEpiclang, emptyPluginDir, repoDir);

    mkdirSync(join(repoDir, "src"));
    writeFileSync(join(repoDir, "src", "main.c"), "int main(void) { return 0; }\n", "utf8");
    writeExecutable(binWithEpiclang, "epiclang", "exit 0");

    const clientNoRepo = await connectInMemory(
      { env: { PATH: emptyBin, HOME: "/tmp" }, pluginSearchPaths: [emptyPluginDir] },
      cleanups,
    );
    const repoMissingRes = await clientNoRepo.callTool({
      name: "style_check_repo",
      arguments: { path: repoDir },
    });
    expect(repoMissingRes.isError).not.toBe(true);
    const repoPayload = parseToolJson(repoMissingRes);
    expect(repoPayload.status).toBe("not_installed");
    expect(String(repoPayload.message)).toContain("non installé");
    expect(repoPayload.missing).toEqual(["banana-check-repo"]);

    const clientNoPlugin = await connectInMemory(
      { env: { PATH: binWithEpiclang, HOME: "/tmp" }, pluginSearchPaths: [emptyPluginDir] },
      cleanups,
    );
    const codeMissingPluginRes = await clientNoPlugin.callTool({
      name: "style_check_code",
      arguments: { path: repoDir },
    });
    expect(codeMissingPluginRes.isError).not.toBe(true);
    const codePayload = parseToolJson(codeMissingPluginRes);
    expect(codePayload.status).toBe("not_installed");
    expect(String(codePayload.message)).toContain("non installé");
    expect(codePayload.missing).toEqual(["epiclang-plugin-banana.so"]);
  });

  it("checks C files, excludes .git/tests/bonus and outside symlinks, filters env, and leaves repo unchanged", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const pluginDir = makeTempDir("epihub-style-plug-");
    const repoDir = makeTempDir("epihub-style-repo-");
    const outsideDir = makeTempDir("epihub-style-outside-");
    const logDir = makeTempDir("epihub-style-log-");
    tempDirs.push(binDir, pluginDir, repoDir, outsideDir, logDir);

    writeFileSync(join(pluginDir, "epiclang-plugin-banana.so"), "", "utf8");
    mkdirSync(join(repoDir, "src"));
    mkdirSync(join(repoDir, ".git"));
    mkdirSync(join(repoDir, "tests"));
    mkdirSync(join(repoDir, "bonus"));
    writeFileSync(join(repoDir, "src", "main.c"), "int main(void) { return 0; }\n", "utf8");
    writeFileSync(join(repoDir, ".git", "ignored.c"), "int a;\n", "utf8");
    writeFileSync(join(repoDir, "tests", "test_a.c"), "int b;\n", "utf8");
    writeFileSync(join(repoDir, "bonus", "extra.c"), "int c;\n", "utf8");
    writeFileSync(join(outsideDir, "secret.c"), "int d;\n", "utf8");
    symlinkSync(join(outsideDir, "secret.c"), join(repoDir, "src", "escape.c"));

    const before = snapshotTree(repoDir);

    writeExecutable(
      binDir,
      "epiclang",
      [
        `echo "$*" >> "${logDir}/args.log"`,
        `if [ -n "$SUPER_SECRET" ]; then echo "LEAKED" >> "${logDir}/env.log"; fi`,
        'echo "src/main.c:4:12: warning: [Banana] [Major] too many arguments (C-F5)" >&2',
        'echo "src/main.c:9:1: note: clang note ignored" >&2',
        "exit 0",
      ].join("\n"),
    );

    const client = await connectInMemory(
      {
        env: { PATH: binDir, HOME: "/tmp", SUPER_SECRET: "DO-NOT-PASS" },
        pluginSearchPaths: [pluginDir],
      },
      cleanups,
    );

    const res = parseToolJson(
      await client.callTool({ name: "style_check_code", arguments: { path: repoDir } }),
    );
    expect(res.status).toBe("ok");
    expect(res.filesChecked).toBe(1);
    expect(res.violations).toEqual([
      {
        file: "src/main.c",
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
    expect(argsLog).toContain("src/main.c");
    expect(argsLog).not.toContain("ignored.c");
    expect(argsLog).not.toContain("test_a.c");
    expect(argsLog).not.toContain("extra.c");
    expect(argsLog).not.toContain("escape.c");
    expect(() => readFileSync(join(logDir, "env.log"), "utf8")).toThrow();
  });

  it("bounds command timeout and excessive output without crashing", async () => {
    const binDir = makeTempDir("epihub-style-bin-");
    const repoDir = makeTempDir("epihub-style-repo-");
    tempDirs.push(binDir, repoDir);

    writeExecutable(
      binDir,
      "banana-check-repo",
      `exec "${process.execPath}" -e "setTimeout(() => {}, 2000)"`,
    );
    const timeoutClient = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, timeoutMs: 150 },
      cleanups,
    );
    const timeoutRes = parseToolJson(
      await timeoutClient.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    expect(timeoutRes.status).toBe("error");
    expect(String(timeoutRes.message)).toContain("délai dépassé");

    writeExecutable(
      binDir,
      "banana-check-repo",
      `exec "${process.execPath}" -e "process.stdout.write('A'.repeat(4096)); process.exit(1);"`,
    );
    const overflowClient = await connectInMemory(
      { env: { PATH: binDir, HOME: "/tmp" }, maxOutputBytes: 256 },
      cleanups,
    );
    const overflowRes = parseToolJson(
      await overflowClient.callTool({ name: "style_check_repo", arguments: { path: repoDir } }),
    );
    expect(overflowRes.status).toBe("error");
    expect(String(overflowRes.message)).toContain("sortie trop longue");
  });

  it("works end-to-end over stdio transport (tools/list and style_status)", async () => {
    const client = new Client({ name: "stdio-e2e-client", version: "0.1.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("src/connectors/style/server.ts")],
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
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

    const statusRes = parseToolJson(
      await client.callTool({ name: "style_status", arguments: {} }),
    );
    expect(typeof statusRes.ready).toBe("boolean");
    expect(statusRes.installed).toBeDefined();
  });
});
