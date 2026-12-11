import { describe, expect, it } from "vitest";
import {
  buildInstallInstructions,
  parseCodeOutput,
  parseRepoOutput,
  sanitizeText,
} from "../../../src/connectors/style/logic.ts";

describe("style connector logic", () => {
  it("parses banana-check-repo output with C-O1 and C-O4 violations and ignores info lines", () => {
    const raw = [
      "Checking delivery files in .",
      "./mon_binaire: [Banana] [Major] unwanted binary file (C-O1)",
      "./include/foo.c~: [Banana] [Minor] backup file should not be delivered (C-O4)",
      "\u001b[31m./src/bad\u001b[0m: [Banana] [Info] trailing space (C-G3)",
    ].join("\n");

    const result = parseRepoOutput(raw);
    expect(result.violations).toEqual([
      {
        file: "./mon_binaire",
        severity: "Major",
        message: "unwanted binary file",
        rule: "C-O1",
      },
      {
        file: "./include/foo.c~",
        severity: "Minor",
        message: "backup file should not be delivered",
        rule: "C-O4",
      },
      {
        file: "./src/bad",
        severity: "Info",
        message: "trailing space",
        rule: "C-G3",
      },
    ]);
    expect(result.summary).toEqual({
      Fatal: 0,
      Major: 1,
      Minor: 1,
      Info: 1,
      total: 3,
    });
  });

  it("parses epiclang Banana diagnostics and counts other clang diagnostics separately", () => {
    const repoRoot = "/tmp/fake-repo";
    const raw = [
      "/tmp/fake-repo/src/main.c:12:5: warning: [Banana] [Major] function too long (C-F4)",
      "src/utils.c:3:81: warning: [Banana] [Minor] line exceeds 80 columns (C-F3)",
      "src/utils.c:7:1: error: expected ';' after expression",
      "src/utils.c:7:1: note: to match this '{'",
      "src/crit.c:1:1: warning: [Banana] [Fatal] missing header (C-H1)",
    ].join("\n");

    const result = parseCodeOutput(raw, repoRoot);
    expect(result.violations).toEqual([
      {
        file: "src/main.c",
        line: 12,
        column: 5,
        severity: "Major",
        message: "function too long",
        rule: "C-F4",
      },
      {
        file: "src/utils.c",
        line: 3,
        column: 81,
        severity: "Minor",
        message: "line exceeds 80 columns",
        rule: "C-F3",
      },
      {
        file: "src/crit.c",
        line: 1,
        column: 1,
        severity: "Fatal",
        message: "missing header",
        rule: "C-H1",
      },
    ]);
    expect(result.summary).toEqual({
      Fatal: 1,
      Major: 1,
      Minor: 1,
      Info: 0,
      total: 3,
    });
    expect(result.otherDiagnosticsCount).toBe(2);
  });

  it("sanitizes ANSI and bidirectional control sequences", () => {
    expect(sanitizeText("\u001b[31mrouge\u001b[0m\u202ecache\u2069\x07")).toBe("rougecache");
  });

  it("builds installation instructions mentioning Debian/Ubuntu and other systems", () => {
    const text = buildInstallInstructions(["epiclang", "epiclang-plugin-banana.so"]);
    expect(text).toContain("epiclang");
    expect(text).toContain("ppa:epitech/ppa");
    expect(text).toContain("Docker");
    expect(text).toContain("Epitech");
  });
});
