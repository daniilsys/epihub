#!/usr/bin/env python3
"""PreToolUse hook on Bash: refuse the commands CLAUDE.md forbids.

Claude Code sends the tool call as JSON on stdin. Exit code 2 blocks the
command and sends the stderr message back to the agent. Exit code 0 lets it run.

Blocked:
- any push to main, forced push, `push --all` / `--mirror`;
- commit, merge, rebase while on main, `gh pr merge` (only the human merges);
- reading secret files (.env, session.json, tokens.json), `.env.example` allowed;
- skipping permissions (the dangerous flag or `--permission-mode bypassPermissions`);
- review gate: `gh pr create` before the `relecteur` agent ran in this session.

The branch is read where the command runs: a `cd`/`pushd` is followed only when it
is verifiable (existing directory, no expansion, followed by `&&`). Otherwise a git
command that writes is refused: when in doubt, the hook says no.

Limits (decided 11/12): this is a best-effort net, not a security boundary. Code run
by a script, an alias or a file the agent wrote is out of reach. The real barrier for
`main` is the GitHub branch protection, which also applies to admins.
"""
import json
import os
import re
import shlex
import subprocess
import sys

SEPARATORS = {"&&", "||", ";", "|", "&", "|&", ";;"}
GROUPING = {"(", ")", "{", "}"}
SHELL_WORDS = {"sudo", "command", "env", "time", "exec", "nohup", "then", "do", "else", "elif", "if", "while", "until", "!"}
MUTATING = {"commit", "push", "merge", "rebase", "cherry-pick", "am", "revert"}
CD_COMMANDS = {"cd", "pushd"}
UNFOLLOWABLE = {"popd", "dirs"}
CD_OPTIONS = {"-L", "-P", "-e", "-@", "--"}
SHELLS = {"bash", "sh", "zsh", "dash"}
SKIP_FLAG = "--dangerously-" + "skip-permissions"
BYPASS_MODE = "bypass" + "Permissions"
HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?\n\s*\2\s*(?=\n|$)", re.S)
SECRET_FILE = re.compile(
    r"(^|[\s/'\"=])(\.env(?!\.(example|sample|template)\b)(\.[\w-]+)?|session\.json|tokens\.json)(\b|$)"
)
READERS = {
    "cat", "less", "more", "head", "tail", "grep", "rg", "sed", "awk", "bat",
    "strings", "xxd", "od", "base64", "cp", "scp", "rsync", "jq", "python3",
    "python", "node", "open", "source", ".", "nl", "tac", "diff", "vim", "nano",
}


def current_branch(cwd):
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=cwd or None, capture_output=True, text=True, timeout=5,
        )
        return out.stdout.strip()
    except Exception:
        return ""


def segments(command):
    """Split a shell command into (tokens, following separator), quote-aware, heredoc bodies skipped."""
    command = HEREDOC.sub("<<HEREDOC", command)
    lexer = shlex.shlex(command.replace("\n", " ; "), posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        tokens = list(lexer)
    except ValueError:  # unbalanced quotes: fall back to a crude split, still checked
        tokens = command.replace("\n", " ; ").split()
    current = []
    for tok in tokens:
        if tok in SEPARATORS:
            yield current, tok
            current = []
        elif tok in GROUPING:
            continue
        else:
            current.append(tok)
    yield current, ""


def strip_prefix(tokens):
    """Drop env assignments and shell words, so `X=1 exec git push` is seen as git."""
    i = 0
    while i < len(tokens) and (re.match(r"^\w+=", tokens[i]) or tokens[i] in SHELL_WORDS):
        i += 1
    return tokens[i:]


def resolve(path, base):
    path = os.path.expanduser(path)
    return os.path.normpath(path if os.path.isabs(path) else os.path.join(base or os.getcwd(), path))


def unverifiable(path):
    return path == "-" or any(c in path for c in "$`*?")


def git_dir(tokens, cwd):
    """Directory a git command acts on: the last `-C <dir>` resolved against cwd, else cwd.

    Returns None when a `-C` path cannot be verified (expansion or missing directory).
    """
    args, where = tokens[1:], cwd
    while args and args[0].startswith("-"):
        if args[0] == "-C" and len(args) > 1:
            if unverifiable(args[1]):
                return None
            where = resolve(args[1], where)
            if not os.path.isdir(where):
                return None
        args = args[2:] if args[0] in {"-C", "-c"} else args[1:]
    return where


def git_subcommand(tokens):
    args = tokens[1:]
    while args and args[0].startswith("-"):
        args = args[2:] if args[0] in {"-C", "-c"} else args[1:]
    return (args[0], args[1:]) if args else ("", [])


def switches_to_main(sub, rest):
    """`git checkout main` / `git switch main`, not `-b x main` nor `main -- file`."""
    if sub not in {"checkout", "switch"} or "--" in rest:
        return False
    if any(a in {"-b", "-B", "-c", "-C", "--orphan"} for a in rest):
        return False
    return [a for a in rest if not a.startswith("-")] == ["main"]


def check_git(sub, rest, branch):
    if sub == "push":
        if any(a.startswith("--force") or a == "-f" for a in rest) or any(a.startswith("+") for a in rest):
            return "pas de push force"
        if any(a in {"--all", "--mirror"} for a in rest):
            return "pas de push --all ni --mirror : pousse seulement ta branche"
        refs = [a for a in rest if not a.startswith("-")]
        targets = refs[1:] if len(refs) > 1 else []
        if any(t == "main" or t.endswith(":main") or t.endswith("/main") for t in targets):
            return "pas de push vers main, passer par une branche et une PR"
        if not targets and branch == "main":
            return "tu es sur main : pas de push direct, cree une branche"
    if sub == "commit" and branch == "main":
        return "pas de commit sur main, cree une branche (feature/... ou fix/...)"
    if sub == "merge" and branch == "main":
        return "pas de merge dans main par l'agent : seul l'humain fusionne"
    if sub == "rebase" and branch == "main":
        return "pas de rebase sur main"
    if sub == "branch" and any(a in {"-D", "-d", "--delete"} for a in rest) and "main" in rest:
        return "on ne supprime pas main"
    return None


def check_gh(tokens):
    if len(tokens) >= 3 and tokens[0] == "gh" and tokens[1] == "pr" and tokens[2] == "merge":
        return "pas de gh pr merge : seul l'humain fusionne apres relecture"
    return None


def check_secret(tokens):
    if not tokens:
        return None
    cmd = tokens[0].rsplit("/", 1)[-1]
    if cmd not in READERS:
        return None
    for t in tokens[1:]:
        if SECRET_FILE.search(t):
            return f"lecture de secret interdite ({t}) : les connecteurs gerent leurs jetons eux-memes"
    return None


def check_permissions(tokens):
    if not any("claude" in t for t in tokens):
        return None
    joined = " ".join(tokens)
    if SKIP_FLAG in joined or BYPASS_MODE in joined:
        return "le mode qui saute les permissions est interdit"
    return None


def relecteur_ran(transcript_path):
    """True if the transcript shows a call to the `relecteur` subagent."""
    if not transcript_path:
        return False
    try:
        with open(transcript_path, encoding="utf-8") as f:
            for line in f:
                if '"subagent_type"' in line and '"relecteur"' in line:
                    return True
    except OSError:
        return False
    return False


def check_review_gate(tokens, transcript_path):
    if len(tokens) >= 3 and tokens[0] == "gh" and tokens[1] == "pr" and tokens[2] == "create":
        if not relecteur_ran(transcript_path):
            return "porte de revue : lance l'agent relecteur sur la branche avant gh pr create"
    return None


def verdict(command, cwd="", transcript_path="", depth=0):
    """Return a block reason, or None if the command may run."""
    here = cwd or os.getcwd()
    uncertain = False  # a cd we could not follow happened before
    switched_to_main = False  # `git checkout main` earlier in the same command
    branches = {}
    for raw, following in segments(command):
        tokens = strip_prefix(raw)
        if not tokens:
            continue
        reason = check_permissions(tokens)
        if reason:
            return reason
        name = tokens[0].rsplit("/", 1)[-1]
        # nested shells: check what they run, from the current directory
        if depth < 3 and (name == "eval" or (name in SHELLS and "-c" in tokens)):
            inner = " ".join(tokens[1:]) if name == "eval" else " ".join(tokens[tokens.index("-c") + 1:])
            reason = verdict(inner, here, transcript_path, depth + 1)
            if reason:
                return reason
            continue
        if name in UNFOLLOWABLE:
            uncertain = True
            continue
        if name in CD_COMMANDS:
            args = [a for a in tokens[1:] if a not in CD_OPTIONS]
            target = args[0] if args else "~"
            path = resolve(target, here)
            if following == "&&" and not unverifiable(target) and os.path.isdir(path):
                here = path
            else:
                uncertain = True
            continue
        if name == "git":
            tokens = ["git"] + tokens[1:]
            sub, rest = git_subcommand(tokens)
            if switches_to_main(sub, rest):
                switched_to_main = True
            where = git_dir(tokens, here)
            if sub in MUTATING:
                if any(re.match(r"^GIT_(DIR|WORK_TREE)=", t) for t in raw) or any(
                    t.startswith(("--git-dir", "--work-tree")) for t in tokens
                ):
                    return "choix du depot par GIT_DIR, GIT_WORK_TREE ou --git-dir interdit pour une commande git qui ecrit"
                if uncertain or where is None:
                    return "dossier impossible a verifier avant une commande git qui ecrit : utilise `cd <dossier> && git ...` ou `git -C <dossier> ...` avec un chemin explicite"
            if where is not None and where not in branches:
                branches[where] = current_branch(where)
            branch = "main" if switched_to_main else branches.get(where, "")
            reason = check_git(sub, rest, branch)
            if reason:
                return reason
            continue
        reason = check_gh(tokens) or check_secret(tokens) or check_review_gate(tokens, transcript_path)
        if reason:
            return reason
    return None


def main():
    try:
        call = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0
    command = (call.get("tool_input") or {}).get("command", "")
    reason = verdict(command, call.get("cwd", ""), call.get("transcript_path", ""))
    if reason:
        print(f"Bloque par le hook garde-git : {reason}.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
