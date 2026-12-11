/**
 * Filesystem and process execution helpers for the Banana coding style connector.
 * Enforces path containment, minimal child environment, no shell, timeouts, and output caps.
 */

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";

export const DEFAULT_PLUGIN_SEARCH_PATHS = [
  "/usr/local/lib/epiclang/plugins",
  "/usr/lib/epiclang/plugins",
] as const;

export const DEFAULT_PLUGIN_FILENAME = "epiclang-plugin-banana.so";
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024;
export const DEFAULT_MAX_FILES = 500;

const EXCLUDED_DIRS = new Set([".git", "tests", "bonus"]);

export class StyleConnectorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StyleConnectorError";
  }
}

export function buildChildEnv(parentEnv: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  if (parentEnv.PATH !== undefined) env.PATH = parentEnv.PATH;
  if (parentEnv.HOME !== undefined) env.HOME = parentEnv.HOME;
  return env;
}

export async function findExecutableOnPath(
  command: string,
  pathEnv: string | undefined,
): Promise<boolean> {
  if (!command) return false;
  if (isAbsolute(command)) {
    try {
      const st = await stat(command);
      if (!st.isFile()) return false;
      await access(command, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  if (!pathEnv) return false;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      const st = await stat(candidate);
      if (!st.isFile()) continue;
      await access(candidate, constants.X_OK);
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function findPlugin(
  searchPaths: readonly string[],
  pluginFilename = DEFAULT_PLUGIN_FILENAME,
): Promise<boolean> {
  for (const dir of searchPaths) {
    const candidate = join(dir, pluginFilename);
    try {
      const st = await stat(candidate);
      if (st.isFile()) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function resolveRepoDir(inputPath: string): Promise<string> {
  if (!isAbsolute(inputPath)) {
    throw new StyleConnectorError("Le chemin fourni doit être absolu.");
  }
  let resolved: string;
  try {
    resolved = await realpath(inputPath);
  } catch {
    throw new StyleConnectorError("Le dossier spécifié est introuvable.");
  }
  let st;
  try {
    st = await stat(resolved);
  } catch {
    throw new StyleConnectorError("Le dossier spécifié est inaccessible.");
  }
  if (!st.isDirectory()) {
    throw new StyleConnectorError("Le chemin spécifié doit être un dossier existant.");
  }
  return resolved;
}

function isInsideRoot(candidateRealPath: string, rootRealPath: string): boolean {
  if (candidateRealPath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidateRealPath.startsWith(prefix);
}

export async function collectCFiles(
  repoRoot: string,
  maxFiles = DEFAULT_MAX_FILES,
): Promise<{ files: string[]; truncated: boolean }> {
  const collected: string[] = [];
  const visitedDirs = new Set<string>([repoRoot]);
  let truncated = false;

  async function walk(currentDir: string): Promise<void> {
    if (truncated) return;
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (truncated) return;
      if (EXCLUDED_DIRS.has(entry.name)) continue;

      const fullPath = join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        let resolved: string;
        try {
          resolved = await realpath(fullPath);
        } catch {
          continue;
        }
        if (!isInsideRoot(resolved, repoRoot)) continue;
        let st;
        try {
          st = await stat(resolved);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          if (!visitedDirs.has(resolved)) {
            visitedDirs.add(resolved);
            await walk(resolved);
          }
        } else if (st.isFile() && entry.name.endsWith(".c")) {
          if (collected.length >= maxFiles) {
            truncated = true;
            return;
          }
          collected.push(relative(repoRoot, resolved));
        }
        continue;
      }

      if (entry.isDirectory()) {
        let resolvedDir: string;
        try {
          resolvedDir = await realpath(fullPath);
        } catch {
          continue;
        }
        if (!isInsideRoot(resolvedDir, repoRoot)) continue;
        if (!visitedDirs.has(resolvedDir)) {
          visitedDirs.add(resolvedDir);
          await walk(resolvedDir);
        }
        continue;
      }

      if (entry.isFile() && entry.name.endsWith(".c")) {
        if (collected.length >= maxFiles) {
          truncated = true;
          return;
        }
        collected.push(relative(repoRoot, fullPath));
      }
    }
  }

  await walk(repoRoot);
  return { files: collected, truncated };
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputTruncated: boolean;
  notFound: boolean;
  errorMessage?: string;
}

export async function runBoundedExecFile(
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: Record<string, string>;
    timeoutMs: number;
    maxOutputBytes: number;
    signal?: AbortSignal;
  },
): Promise<CommandResult> {
  return new Promise((resolvePromise) => {
    execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: options.maxOutputBytes,
        encoding: "utf8",
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolvePromise({
            exitCode: 0,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            timedOut: false,
            outputTruncated: false,
            notFound: false,
          });
          return;
        }

        const err = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: string | null;
          code?: string | number;
        };

        if (err.code === "ENOENT") {
          resolvePromise({
            exitCode: null,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            timedOut: false,
            outputTruncated: false,
            notFound: true,
          });
          return;
        }

        if (
          err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ||
          err.code === "ERR_CHILD_PROCESS_MAX_BUFFER" ||
          err.message?.includes("maxBuffer")
        ) {
          resolvePromise({
            exitCode: null,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            timedOut: false,
            outputTruncated: true,
            notFound: false,
          });
          return;
        }

        if (err.killed || err.signal === "SIGTERM" || err.signal === "SIGKILL") {
          resolvePromise({
            exitCode: null,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            timedOut: true,
            outputTruncated: false,
            notFound: false,
          });
          return;
        }

        const rawCode: unknown = err.code;
        if (typeof rawCode === "number") {
          resolvePromise({
            exitCode: rawCode,
            stdout: stdout ?? "",
            stderr: stderr ?? "",
            timedOut: false,
            outputTruncated: false,
            notFound: false,
          });
          return;
        }

        resolvePromise({
          exitCode: null,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          timedOut: false,
          outputTruncated: false,
          notFound: false,
          errorMessage: err.message,
        });
      },
    );
  });
}
