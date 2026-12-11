#!/usr/bin/env node
/**
 * Standalone stdio MCP server (`epihub-style-mcp`) for Epitech Banana coding style checks.
 * Exposes: style_status, style_check_repo, style_check_code.
 */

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
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_PLUGIN_FILENAME,
  DEFAULT_PLUGIN_SEARCH_PATHS,
  DEFAULT_TIMEOUT_MS,
  findExecutableOnPath,
  findPlugin,
  resolveRepoDir,
  runBoundedExecFile,
  StyleConnectorError,
} from "./runner.ts";

export interface StyleMcpServerOptions {
  epiclangCommand?: string;
  bananaCheckRepoCommand?: string;
  pluginSearchPaths?: readonly string[];
  pluginFilename?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
  maxFiles?: number;
}

function okJson(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  const message =
    err instanceof StyleConnectorError
      ? err.message
      : "Erreur interne du connecteur style.";
  return {
    isError: true,
    content: [{ type: "text" as const, text: sanitizeText(message) }],
  };
}

export function createStyleMcpServer(options: StyleMcpServerOptions = {}): McpServer {
  const epiclangCommand = options.epiclangCommand ?? "epiclang";
  const bananaCheckRepoCommand = options.bananaCheckRepoCommand ?? "banana-check-repo";
  const pluginSearchPaths = options.pluginSearchPaths ?? DEFAULT_PLUGIN_SEARCH_PATHS;
  const pluginFilename = options.pluginFilename ?? DEFAULT_PLUGIN_FILENAME;
  const parentEnv = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;

  async function inspectInstallation() {
    const [epiclang, plugin, bananaCheckRepo] = await Promise.all([
      findExecutableOnPath(epiclangCommand, parentEnv.PATH),
      findPlugin(pluginSearchPaths, pluginFilename),
      findExecutableOnPath(bananaCheckRepoCommand, parentEnv.PATH),
    ]);
    const missing: string[] = [];
    if (!epiclang) missing.push("epiclang");
    if (!plugin) missing.push(pluginFilename);
    if (!bananaCheckRepo) missing.push("banana-check-repo");
    return {
      installed: { epiclang, plugin, bananaCheckRepo },
      missing,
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
        "Vérifie si epiclang, le plug-in epiclang-plugin-banana.so et banana-check-repo sont installés sur la machine.",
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
        const hasCmd = await findExecutableOnPath(bananaCheckRepoCommand, parentEnv.PATH);
        if (!hasCmd) {
          const missing = ["banana-check-repo"];
          return okJson({
            status: "not_installed",
            missing,
            message: "non installé : banana-check-repo introuvable sur le PATH.",
            instructions: buildInstallInstructions(missing),
          });
        }

        const result = await runBoundedExecFile(bananaCheckRepoCommand, [], {
          cwd: repoRoot,
          env: buildChildEnv(parentEnv),
          timeoutMs,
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
            status: "error",
            message: `délai dépassé (${timeoutMs} ms) lors de l'exécution de banana-check-repo.`,
          });
        }
        if (result.outputTruncated) {
          return okJson({
            status: "error",
            message: `sortie trop longue, bornée à ${maxOutputBytes} octets.`,
          });
        }
        if (result.exitCode !== 0 && result.exitCode !== 1) {
          return okJson({
            status: "error",
            message: sanitizeText(
              result.errorMessage ??
                `banana-check-repo a échoué (code ${result.exitCode ?? "inconnu"}).`,
            ),
          });
        }

        const parsed = parseRepoOutput(`${result.stdout}\n${result.stderr}`);
        return okJson({
          status: "ok",
          violations: parsed.violations,
          summary: parsed.summary,
        });
      } catch (err) {
        return errorResult(err);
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
        const [hasEpiclang, hasPlugin] = await Promise.all([
          findExecutableOnPath(epiclangCommand, parentEnv.PATH),
          findPlugin(pluginSearchPaths, pluginFilename),
        ]);

        const missing: string[] = [];
        if (!hasEpiclang) missing.push("epiclang");
        if (!hasPlugin) missing.push(pluginFilename);
        if (missing.length > 0) {
          return okJson({
            status: "not_installed",
            missing,
            message: `non installé : ${missing.join(", ")} manquant(s).`,
            instructions: buildInstallInstructions(missing),
          });
        }

        const { files, truncated: filesTruncated } = await collectCFiles(repoRoot, maxFiles);
        const includeArg = `-I${join(repoRoot, "include")}`;
        const childEnv = buildChildEnv(parentEnv);
        const allViolations: CodeViolation[] = [];
        let otherDiagnosticsCount = 0;

        for (const relFile of files) {
          const result = await runBoundedExecFile(
            epiclangCommand,
            ["-c", "-o", "/dev/null", "-fno-color-diagnostics", includeArg, relFile],
            {
              cwd: repoRoot,
              env: childEnv,
              timeoutMs,
              maxOutputBytes,
              signal: extra.signal,
            },
          );

          if (result.notFound) {
            return okJson({
              status: "not_installed",
              missing: ["epiclang"],
              message: "non installé : epiclang introuvable sur le PATH.",
              instructions: buildInstallInstructions(["epiclang"]),
            });
          }
          if (result.timedOut) {
            return okJson({
              status: "error",
              message: `délai dépassé (${timeoutMs} ms) lors de l'analyse de ${sanitizeText(relFile)}.`,
            });
          }
          if (result.outputTruncated) {
            return okJson({
              status: "error",
              message: `sortie trop longue, bornée à ${maxOutputBytes} octets.`,
            });
          }

          const parsed = parseCodeOutput(`${result.stderr}\n${result.stdout}`, repoRoot);
          allViolations.push(...parsed.violations);
          otherDiagnosticsCount += parsed.otherDiagnosticsCount;
        }

        return okJson({
          status: "ok",
          filesChecked: files.length,
          filesTruncated,
          violations: allViolations,
          summary: summarizeSeverities(allViolations),
          otherDiagnosticsCount,
        });
      } catch (err) {
        return errorResult(err);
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
