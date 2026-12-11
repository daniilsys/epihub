/**
 * Pure business logic for the Banana coding style connector:
 * control-sequence sanitization, path normalization, output parsing,
 * severity summaries, and install guidance.
 */

import { isAbsolute, relative, resolve } from "node:path";

export type Severity = "Fatal" | "Major" | "Minor" | "Info";

export interface RepoViolation {
  file: string;
  severity: Severity;
  message: string;
  rule: string;
}

export interface CodeViolation {
  file: string;
  line: number;
  column: number;
  severity: Severity;
  message: string;
  rule: string;
}

export interface SeveritySummary {
  Fatal: number;
  Major: number;
  Minor: number;
  Info: number;
  total: number;
}

const OUTSIDE_REPO_LABEL = "<hors dépôt>";

const CONTROL_SEQ_RE =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][\s\S]*?(?:\x07|\x1b\\)|[@-_])|[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

const REPO_LINE_RE =
  /^(.+?):\s+\[Banana\]\s+\[(Fatal|Major|Minor|Info)\]\s+(.+?)\s+\(([A-Z0-9-]+)\)$/;

const CODE_LINE_RE =
  /^(.+?):(\d+):(\d+):\s+warning:\s+\[Banana\]\s+\[(Fatal|Major|Minor|Info)\]\s+(.+?)\s+\(([A-Z0-9-]+)\)$/;

const CLANG_DIAG_RE = /^.+?:\d+:\d+:\s+(fatal error|error|warning|note):/;

export function sanitizeText(text: string): string {
  return text.replace(CONTROL_SEQ_RE, "");
}

export function normalizeRepoPath(file: string, repoRoot: string): string {
  const candidate = isAbsolute(file) ? file : resolve(repoRoot, file);
  const rel = relative(repoRoot, candidate);
  if (rel === "") return ".";
  if (rel.startsWith("..") || isAbsolute(rel)) {
    return OUTSIDE_REPO_LABEL;
  }
  return rel;
}

export function summarizeSeverities(
  violations: ReadonlyArray<{ severity: Severity }>,
): SeveritySummary {
  const summary: SeveritySummary = {
    Fatal: 0,
    Major: 0,
    Minor: 0,
    Info: 0,
    total: 0,
  };
  for (const v of violations) {
    summary[v.severity] += 1;
    summary.total += 1;
  }
  return summary;
}

export function parseRepoOutput(
  output: string,
  repoRoot: string,
): {
  violations: RepoViolation[];
  summary: SeveritySummary;
} {
  const violations: RepoViolation[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = sanitizeText(rawLine).trim();
    if (!line) continue;
    const match = REPO_LINE_RE.exec(line);
    if (!match) continue;
    const [, file, severity, message, rule] = match;
    if (!file || !severity || !message || !rule) continue;
    violations.push({
      file: normalizeRepoPath(file, repoRoot),
      severity: severity as Severity,
      message,
      rule,
    });
  }
  return {
    violations,
    summary: summarizeSeverities(violations),
  };
}

export function parseCodeOutput(
  output: string,
  repoRoot: string,
): {
  violations: CodeViolation[];
  summary: SeveritySummary;
  otherDiagnosticsCount: number;
  hasClangError: boolean;
} {
  const violations: CodeViolation[] = [];
  let otherDiagnosticsCount = 0;
  let hasClangError = false;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = sanitizeText(rawLine).trim();
    if (!line) continue;
    const match = CODE_LINE_RE.exec(line);
    if (match) {
      const [, file, lineStr, colStr, severity, message, rule] = match;
      if (!file || !lineStr || !colStr || !severity || !message || !rule) continue;
      violations.push({
        file: normalizeRepoPath(file, repoRoot),
        line: Number.parseInt(lineStr, 10),
        column: Number.parseInt(colStr, 10),
        severity: severity as Severity,
        message,
        rule,
      });
      continue;
    }
    const diagMatch = CLANG_DIAG_RE.exec(line);
    if (diagMatch) {
      otherDiagnosticsCount += 1;
      if (diagMatch[1] === "error" || diagMatch[1] === "fatal error") {
        hasClangError = true;
      }
    }
  }

  return {
    violations,
    summary: summarizeSeverities(violations),
    otherDiagnosticsCount,
    hasClangError,
  };
}

export function buildInstallInstructions(missing: ReadonlyArray<string>): string {
  const missingLabel = missing.length > 0 ? `Composants manquants : ${missing.join(", ")}. ` : "";
  return [
    `${missingLabel}Installation du Banana Coding Style Checker :`,
    "- Debian / Ubuntu : installer d'abord epiclang (depuis le depot Epitech/epiclang), puis executer :",
    "  sudo add-apt-repository ppa:epitech/ppa && sudo apt update && sudo apt install banana-coding-style-checker",
    "- Autres systemes (macOS, etc.) : construire l'image Docker depuis le depot Banana, ou compiler le plug-in manuellement et copier banana-check-repo dans /usr/local/bin.",
    "- Prerequis : l'acces au depot Epitech/banana-coding-style-checker necessite d'etre membre de l'organisation GitHub Epitech.",
  ].join("\n");
}
