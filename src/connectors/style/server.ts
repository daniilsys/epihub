#!/usr/bin/env node
/**
 * Standalone stdio MCP server (`epihub-style-mcp`) for Epitech Banana coding style checks.
 * Exposes: style_status, style_check_repo, style_check_code.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  buildInstallInstructions,
  parseCodeOutput,
  parseRepoOutput,
  sanitizeText,
  summarizeSeverities,
  type CodeViolation,
} from "./logic.ts";
import {
  buildChildEnv,
  collectCFiles,
  DEFAULT_CODE_TIMEOUT_MS,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_PLUGIN_FILENAME,
  DEFAULT_PLUGIN_SEARCH_PATHS,
  DEFAULT_REPO_TIMEOUT_MS,
  findPlugin,
  resolveExecutableOnPath,
  resolveIncludeDir,
  resolveRepoDir,
  runBoundedSpawn,
  StyleConnectorError,
} from "./runner.ts";

export interface StyleMcpServerOptions {
  epiclangCommand?: string;
  bananaCheckRepoCommand?: string;
  pluginSearchPaths?: readonly string[];
  pluginFilename?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  repoTimeoutMs?: number;
  codeTimeoutMs?: number;
  maxOutputBytes?: number;
  maxFiles?: number;
}

const PLUGIN_NOT_LOADED_LABEL = "plug-in Banana non chargé par epiclang";
const PROBE_C_CONTENT =
  "int main(void) { int very_long_variable_name_exceeding_eighty_columns_for_banana_probe = 0; return very_long_variable_name_exceeding_eighty_columns_for_banana_probe; }\n";

function okJson(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorPayload(message: string) {
  return okJson({
    status: "error",
    message: sanitizeText(message),
  });
}

export function createStyleMcpServer(options: StyleMcpServerOptions = {}): McpServer {
  const epiclangCommand = options.epiclangCommand ?? "epiclang";
  const bananaCheckRepoCommand = options.bananaCheckRepoCommand ?? "banana-check-repo";
  const pluginSearchPaths = options.pluginSearchPaths ?? DEFAULT_PLUGIN_SEARCH_PATHS;
  const pluginFilename = options.pluginFilename ?? DEFAULT_PLUGIN_FILENAME;
  const parentEnv = options.env ?? process.env;
  const repoTimeoutMs = options.repoTimeoutMs ?? options.timeoutMs ?? DEFAULT_REPO_TIMEOUT_MS;
  const codeTimeoutMs = options.codeTimeoutMs ?? options.timeoutMs ?? DEFAULT_CODE_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;

  let cachedProbe: { epiclangPath: string; loaded: boolean } | undefined;

  async function probePlugin(epiclangPath: string): Promise<boolean> {
    if (cachedProbe && cachedProbe.epiclangPath === epiclangPath) {
      return cachedProbe.loaded;
    }
    const probeDir = await mkdtemp(join(tmpdir(), "epihub-style-probe-"));
    try {
      await writeFile(join(probeDir, "probe.c"), PROBE_C_CONTENT, "utf8");
      const result = await runBoundedSpawn(
        epiclangPath,
        ["-c", "-o", "/dev/null", "-fno-color-diagnostics", "./probe.c"],
        {
          cwd: probeDir,
          env: buildChildEnv(parentEnv),
          timeoutMs: 10_000,
          maxOutputBytes: 64 * 1024,
        },
      );
      if (result.notFound || result.timedOut) {
        cachedProbe = { epiclangPath, loaded: false };
        return false;
      }
      const parsed = parseCodeOutput(`${result.stderr}\n${result.stdout}`, probeDir);
      const loaded = parsed.violations.length > 0;
      cachedProbe = { epiclangPath, loaded };
      return loaded;
    } finally {
      await rm(probeDir, { recursive: true, force: true });
    }
  }

  async function inspectInstallation() {
    const [epiclangPath, hasPluginFile, bananaPath] = await Promise.all([
      resolveExecutableOnPath(epiclangCommand, parentEnv.PATH),
      findPlugin(pluginSearchPaths, pluginFilename),
      resolveExecutableOnPath(bananaCheckRepoCommand, parentEnv.PATH),
    ]);

    const epiclang = epiclangPath !== null;
    const bananaCheckRepo = bananaPath !== null;
    let plugin = hasPluginFile;
    const missing: string[] = [];

    if (!epiclang) missing.push("epiclang");
    if (!hasPluginFile) {
      missing.push(pluginFilename);
    } else if (epiclangPath) {
      const loaded = await probePlugin(epiclangPath);
      if (!loaded) {
        plugin = false;
        missing.push(PLUGIN_NOT_LOADED_LABEL);
      }
    }
    if (!bananaCheckRepo) missing.push("banana-check-repo");

    return {
      installed: { epiclang, plugin, bananaCheckRepo },
      missing,
      epiclangPath,
      bananaPath,
    };
  }

  const server = new McpServer({
    name: "epihub-style-mcp",
    version: "0.1.0",
  });

  server.registerTool(
    "style_status",
    {
      description:
        "Vérifie si epiclang, le plug-in epiclang-plugin-banana.so (chargé par epiclang) et banana-check-repo sont installés sur la machine.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { installed, missing } = await inspectInstallation();
      const ready = missing.length === 0;
      return okJson({
        ready,
        installed,
        missing,
        ...(ready ? {} : { instructions: buildInstallInstructions(missing) }),
      });
    },
  );

  server.registerTool(
    "style_check_repo",
    {
      description:
        "Lance banana-check-repo sur le dépôt donné et retourne les fautes de norme (fichier, gravité, message, règle) et un résumé par gravité.",
      inputSchema: {
        path: z.string().min(1).describe("Chemin absolu du dossier du dépôt à vérifier."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ path: inputPath }, extra) => {
      try {
        const repoRoot = await resolveRepoDir(inputPath);
        const bananaPath = await resolveExecutableOnPath(bananaCheckRepoCommand, parentEnv.PATH);
        if (!bananaPath) {
          const missing = ["banana-check-repo"];
          return okJson({
            status: "not_installed",
            missing,
            message: "non installé : banana-check-repo introuvable sur le PATH.",
            instructions: buildInstallInstructions(missing),
          });
        }

        const result = await runBoundedSpawn(bananaPath, [], {
          cwd: repoRoot,
          env: buildChildEnv(parentEnv),
          timeoutMs: repoTimeoutMs,
          maxOutputBytes,
          signal: extra.signal,
        });

        if (result.notFound) {
          const missing = ["banana-check-repo"];
          return okJson({
            status: "not_installed",
            missing,
            message: "non installé : banana-check-repo introuvable sur le PATH.",
            instructions: buildInstallInstructions(missing),
          });
        }
        if (result.timedOut) {
          return okJson({
            status: "incomplete",
            timedOut: true,
            message: "délai dépassé lors de l'exécution de banana-check-repo.",
          });
        }
        if (result.outputTruncated) {
          return okJson({
            status: "incomplete",
            outputTruncated: true,
            message: "sortie trop longue lors de l'exécution de banana-check-repo.",
          });
        }
        if (result.exitCode !== 0 && result.exitCode !== 1) {
          return errorPayload("banana-check-repo a échoué.");
        }

        const parsed = parseRepoOutput(`${result.stdout}\n${result.stderr}`, repoRoot);
        if (result.exitCode === 1 && parsed.violations.length === 0) {
          return errorPayload("banana-check-repo a échoué sans produire de diagnostic reconnu.");
        }

        return okJson({
          status: "ok",
          violations: parsed.violations,
          summary: parsed.summary,
        });
      } catch (err) {
        if (err instanceof StyleConnectorError) {
          return errorPayload(err.message);
        }
        return errorPayload("Erreur interne du connecteur style.");
      }
    },
  );

  server.registerTool(
    "style_check_code",
    {
      description:
        "Analyse les fichiers C du dépôt avec epiclang et le plug-in Banana (hors .git, tests, bonus) et retourne les fautes (fichier, ligne, colonne, gravité, règle).",
      inputSchema: {
        path: z.string().min(1).describe("Chemin absolu du dossier du dépôt à analyser."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ path: inputPath }, extra) => {
      try {
        const repoRoot = await resolveRepoDir(inputPath);
        const [epiclangPath, hasPluginFile] = await Promise.all([
          resolveExecutableOnPath(epiclangCommand, parentEnv.PATH),
          findPlugin(pluginSearchPaths, pluginFilename),
        ]);

        const missing: string[] = [];
        if (!epiclangPath) missing.push("epiclang");
        if (!hasPluginFile) missing.push(pluginFilename);
        if (missing.length > 0) {
          return okJson({
            status: "not_installed",
            missing,
            message: `non installé : ${missing.join(", ")} manquant(s).`,
            instructions: buildInstallInstructions(missing),
          });
        }

        const loaded = await probePlugin(epiclangPath!);
        if (!loaded) {
          const probeMissing = [PLUGIN_NOT_LOADED_LABEL];
          return okJson({
            status: "not_installed",
            missing: probeMissing,
            message: `non installé : ${PLUGIN_NOT_LOADED_LABEL}.`,
            instructions: buildInstallInstructions(probeMissing),
          });
        }

        const includeRealPath = await resolveIncludeDir(repoRoot);
        const { files, truncated: filesTruncated } = await collectCFiles(repoRoot, maxFiles);
        const childEnv = buildChildEnv(parentEnv);
        const allViolations: CodeViolation[] = [];
        const failedFiles: Array<{ file: string; reason: string }> = [];
        let otherDiagnosticsCount = 0;
        let filesChecked = 0;
        let remainingBytes = maxOutputBytes;
        const deadline = Date.now() + codeTimeoutMs;

        for (const relFile of files) {
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) {
            return okJson({
              status: "incomplete",
              timedOut: true,
              message: "délai global dépassé lors de l'analyse.",
              filesChecked,
              filesFailed: failedFiles.length,
              failedFiles,
              filesTruncated,
              violations: allViolations,
              summary: summarizeSeverities(allViolations),
              otherDiagnosticsCount,
            });
          }

          const args = [
            "-c",
            "-o",
            "/dev/null",
            "-fno-color-diagnostics",
            ...(includeRealPath ? [`-I${includeRealPath}`] : []),
            `./${relFile}`,
          ];

          const result = await runBoundedSpawn(epiclangPath!, args, {
            cwd: repoRoot,
            env: childEnv,
            timeoutMs: remainingMs,
            maxOutputBytes: Math.max(1, remainingBytes),
            signal: extra.signal,
          });

          if (result.notFound) {
            return okJson({
              status: "not_installed",
              missing: ["epiclang"],
              message: "non installé : epiclang introuvable sur le PATH.",
              instructions: buildInstallInstructions(["epiclang"]),
            });
          }

          remainingBytes -= result.bytesRead;

          if (result.timedOut) {
            return okJson({
              status: "incomplete",
              timedOut: true,
              message: "délai global dépassé lors de l'analyse.",
              filesChecked,
              filesFailed: failedFiles.length,
              failedFiles,
              filesTruncated,
              violations: allViolations,
              summary: summarizeSeverities(allViolations),
              otherDiagnosticsCount,
            });
          }

          if (result.outputTruncated || remainingBytes <= 0) {
            return okJson({
              status: "incomplete",
              outputTruncated: true,
              message: "sortie cumulée trop longue lors de l'analyse.",
              filesChecked,
              filesFailed: failedFiles.length,
              failedFiles,
              filesTruncated,
              violations: allViolations,
              summary: summarizeSeverities(allViolations),
              otherDiagnosticsCount,
            });
          }

          filesChecked += 1;
          const parsed = parseCodeOutput(`${result.stderr}\n${result.stdout}`, repoRoot);
          allViolations.push(...parsed.violations);
          otherDiagnosticsCount += parsed.otherDiagnosticsCount;
          if (result.exitCode !== 0 || parsed.hasClangError) {
            failedFiles.push({ file: relFile, reason: "échec de compilation" });
          }
        }

        return okJson({
          status: failedFiles.length > 0 ? "incomplete" : "ok",
          filesChecked,
          filesFailed: failedFiles.length,
          failedFiles,
          filesTruncated,
          violations: allViolations,
          summary: summarizeSeverities(allViolations),
          otherDiagnosticsCount,
        });
      } catch (err) {
        if (err instanceof StyleConnectorError) {
          return errorPayload(err.message);
        }
        return errorPayload("Erreur interne du connecteur style.");
      }
    },
  );

  return server;
}

export function isMainEntrypoint(importMetaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  return importMetaUrl === pathToFileURL(argv1).href;
}

async function main(): Promise<void> {
  const server = createStyleMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (isMainEntrypoint(import.meta.url, process.argv[1])) {
  main().catch(() => {
    console.error("Erreur fatale du serveur MCP style Epitech.");
    process.exit(1);
  });
}
