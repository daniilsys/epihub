/**
 * Filesystem and process execution helpers for the Banana coding style connector.
 * Enforces path containment, minimal child environment (absolute PATH entries only),
 * no shell, detached process-group termination on timeout/overflow, and output caps.
 *
 * Security limit: banana-check-repo and epiclang subprocesses are not OS-sandboxed
 * (no external dependency allowed); they are restricted to PATH+HOME, cwd=repoRoot,
 * -o /dev/null, and strict realpath checks on collected files and include/.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, readdir, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";

export const DEFAULT_PLUGIN_SEARCH_PATHS = [
  "/usr/local/lib/epiclang/plugins",
  "/usr/lib/epiclang/plugins",
] as const;

export const DEFAULT_PLUGIN_FILENAME = "epiclang-plugin-banana.so";
export const DEFAULT_REPO_TIMEOUT_MS = 30_000;
export const DEFAULT_CODE_TIMEOUT_MS = 120_000;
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
  if (parentEnv.PATH !== undefined) {
    const absEntries = parentEnv.PATH.split(delimiter).filter(
      (entry) => entry.length > 0 && isAbsolute(entry),
    );
    env.PATH = absEntries.join(delimiter);
  }
  if (parentEnv.HOME !== undefined) env.HOME = parentEnv.HOME;
  return env;
}

export async function resolveExecutableOnPath(
  command: string,
  pathEnv: string | undefined,
): Promise<string | null> {
  if (!command) return null;
  if (isAbsolute(command)) {
    try {
      const st = await stat(command);
      if (!st.isFile()) return null;
      await access(command, constants.X_OK);
      return command;
    } catch {
      return null;
    }
  }
  if (!pathEnv) return null;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, command);
    try {
      const st = await stat(candidate);
      if (!st.isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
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

export async function resolveIncludeDir(repoRoot: string): Promise<string | null> {
  const includePath = join(repoRoot, "include");
  try {
    await lstat(includePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw new StyleConnectorError("Le dossier include est inaccessible.");
  }
  let resolved: string;
  try {
    resolved = await realpath(includePath);
  } catch {
    throw new StyleConnectorError("Le dossier include est inaccessible.");
  }
  if (!isInsideRoot(resolved, repoRoot)) {
    throw new StyleConnectorError("Le dossier include pointe hors du dépôt.");
  }
  return resolved;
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
          throw new StyleConnectorError("Un lien symbolique du dépôt est cassé ou inaccessible.");
        }
        if (!isInsideRoot(resolved, repoRoot)) {
          throw new StyleConnectorError("Un lien symbolique pointe hors du dépôt.");
        }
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
        if (!isInsideRoot(resolvedDir, repoRoot)) {
          throw new StyleConnectorError("Un dossier du dépôt pointe hors du dépôt.");
        }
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
  bytesRead: number;
  timedOut: boolean;
  outputTruncated: boolean;
  notFound: boolean;
}

function killProcessGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
      try {
        child.kill(sig);
      } catch {
        // Ignore already exited
      }
    }
  }
}

export async function runBoundedSpawn(
  executablePath: string,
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
    const child = spawn(executablePath, [...args], {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let bytesRead = 0;
    let timedOut = false;
    let outputTruncated = false;
    let notFound = false;
    let settled = false;
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;

    function triggerKill(): void {
      killProcessGroup(child, "SIGTERM");
      if (!killEscalationTimer) {
        killEscalationTimer = setTimeout(() => {
          killProcessGroup(child, "SIGKILL");
        }, 100);
      }
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      triggerKill();
    }, Math.max(1, options.timeoutMs));

    function onAbort(): void {
      timedOut = true;
      triggerKill();
    }

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    function appendChunk(target: Buffer[], chunk: Buffer): void {
      if (outputTruncated) return;
      const remaining = options.maxOutputBytes - bytesRead;
      if (chunk.length > remaining) {
        if (remaining > 0) {
          target.push(chunk.subarray(0, remaining));
          bytesRead += remaining;
        }
        outputTruncated = true;
        triggerKill();
        return;
      }
      target.push(chunk);
      bytesRead += chunk.length;
    }

    child.stdout?.on("data", (chunk: Buffer) => appendChunk(stdoutChunks, chunk));
    child.stderr?.on("data", (chunk: Buffer) => appendChunk(stderrChunks, chunk));

    function finish(exitCode: number | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolvePromise({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        bytesRead,
        timedOut,
        outputTruncated,
        notFound,
      });
    }

    child.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        notFound = true;
      }
      finish(null);
    });

    child.once("close", (code) => {
      finish(code);
    });
  });
}
