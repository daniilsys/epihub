#!/usr/bin/env python3
"""PreToolUse hook on Bash: refuse the commands CLAUDE.md forbids.

Claude Code sends the tool call as JSON on stdin. Exit code 2 blocks the
command and sends the stderr message back to the agent. Exit code 0 lets it run.

Blocked:
- any push to main, any forced push;
- commit or merge while on main, `gh pr merge` (only the human merges);
- reading secret files (.env, session.json, tokens.json), `.env.example` allowed;
- skipping permissions (--dangerously-skip-permissions);
- review gate: `gh pr create` before the `relecteur` agent ran in this session.

The branch is read where the command runs: a `cd`/`pushd` is followed only when it
is verifiable (existing directory, no expansion, followed by `&&`). Otherwise a git
command that writes is refused: when in doubt, the hook says no.
"""
import json
import os
import re
import shlex
import subprocess
import sys

SEGMENT_SPLIT = re.compile(r"(&&|\|\||;|\||\n|(?<![>&])&(?![>&]))")
MUTATING = {"commit", "push", "merge", "rebase", "cherry-pick", "am", "revert"}
CD_COMMANDS = {"cd", "pushd"}
CD_OPTIONS = {"-L", "-P", "-e", "-@", "--"}
SKIP_FLAG = "--dangerously-" + "skip-permissions"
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


def words(segment):
    try:
        return shlex.split(segment)
    except ValueError:
        return segment.split()


def strip_prefix(tokens):
    """Drop env assignments, `sudo`, `command`, so `X=1 git push` is seen as git."""
    i = 0
    while i < len(tokens) and (re.match(r"^\w+=", tokens[i]) or tokens[i] in {"sudo", "command", "env", "time"}):
        i += 1
    return tokens[i:]


def git_dir(tokens, cwd):
    """Directory a git command acts on: the last `-C <dir>` resolved against cwd, else cwd."""
    args, where = tokens[1:], cwd
    while args and args[0].startswith("-"):
        if args[0] == "-C" and len(args) > 1:
            where = resolve(args[1], where)
        args = args[2:] if args[0] in {"-C", "-c"} else args[1:]
    return where


def resolve(path, base):
    path = os.path.expanduser(path)
    return os.path.normpath(path if os.path.isabs(path) else os.path.join(base or os.getcwd(), path))


def check_git(tokens, branch):
    if len(tokens) < 2 or tokens[0] != "git":
        return None
    # skip global options like `git -C dir push`
    args = tokens[1:]
    while args and args[0].startswith("-"):
        args = args[2:] if args[0] in {"-C", "-c"} else args[1:]
    if not args:
        return None
    sub, rest = args[0], args[1:]
    if sub == "push":
        if any(a in {"--force", "-f", "--force-with-lease", "--force-if-includes"} or a.startswith("--force") for a in rest) \
                or any(a.startswith("+") for a in rest):
            return "pas de push force"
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


def cd_target(tokens):
    """Path given to cd/pushd, options skipped; `~` when none, `-` kept (unverifiable)."""
    args = [a for a in tokens[1:] if a not in CD_OPTIONS]
    return args[0] if args else "~"


def git_subcommand(tokens):
    args = tokens[1:]
    while args and args[0].startswith("-"):
        args = args[2:] if args[0] in {"-C", "-c"} else args[1:]
    return (args[0], args[1:]) if args else ("", [])


def verdict(command, cwd="", transcript_path=""):
    """Return a block reason, or None if the command may run."""
    here = cwd or os.getcwd()
    uncertain = False  # a cd we could not follow happened before
    switched_to_main = False  # `git checkout main` earlier in the same command
    branches = {}
    parts = SEGMENT_SPLIT.split(command)
    for i in range(0, len(parts), 2):
        following = parts[i + 1] if i + 1 < len(parts) else ""
        raw = words(parts[i].strip())
        tokens = strip_prefix(raw)
        if not tokens:
            continue
        if SKIP_FLAG in tokens and any(t.rsplit("/", 1)[-1] == "claude" for t in tokens):
            return "le mode qui saute les permissions est interdit"
        if tokens[0] in CD_COMMANDS:
            target = cd_target(tokens)
            path = resolve(target, here)
            if following == "&&" and target != "-" and not any(c in target for c in "$`") and os.path.isdir(path):
                here = path
            else:
                uncertain = True
            continue
        branch = ""
        if tokens[0] == "git":
            sub, rest = git_subcommand(tokens)
            if sub in {"checkout", "switch"} and "main" in rest:
                switched_to_main = True
            if sub in MUTATING:
                if any(re.match(r"^GIT_(DIR|WORK_TREE)=", t) for t in raw) or any(
                    t.startswith(("--git-dir", "--work-tree")) for t in tokens
                ):
                    return "choix du depot par GIT_DIR, GIT_WORK_TREE ou --git-dir interdit pour une commande git qui ecrit"
                if uncertain:
                    return "cd impossible a verifier avant une commande git qui ecrit : utilise `cd <dossier> && git ...` ou `git -C <dossier> ...`"
            where = git_dir(tokens, here)
            if where not in branches:
                branches[where] = current_branch(where)
            branch = "main" if switched_to_main else branches[where]
        reason = (
            check_git(tokens, branch)
            or check_gh(tokens)
            or check_secret(tokens)
            or check_review_gate(tokens, transcript_path)
        )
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
