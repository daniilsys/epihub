"""Tests for garde-git.py. Run: python3 -m unittest discover -s .claude/hooks"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
HOOK = os.path.join(HERE, "garde-git.py")
spec = importlib.util.spec_from_file_location("garde_git", HOOK)
garde = importlib.util.module_from_spec(spec)
spec.loader.exec_module(garde)


def make_repo(branch):
    d = tempfile.mkdtemp()
    run = lambda *a: subprocess.run(a, cwd=d, capture_output=True, check=True)
    run("git", "init", "-q", "-b", "main")
    run("git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init")
    if branch != "main":
        run("git", "checkout", "-q", "-b", branch)
    return d


class Blocks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.main = make_repo("main")
        cls.feature = make_repo("feature/x")

    def blocked(self, cmd, cwd=None, transcript=""):
        return garde.verdict(cmd, cwd or self.feature, transcript)

    def test_push_to_main(self):
        self.assertIsNotNone(self.blocked("git push origin main"))
        self.assertIsNotNone(self.blocked("git push origin HEAD:main"))
        self.assertIsNotNone(self.blocked("cd x && git push origin main"))

    def test_bare_push_on_main(self):
        self.assertIsNotNone(self.blocked("git push", cwd=self.main))

    def test_force_push(self):
        self.assertIsNotNone(self.blocked("git push --force origin feature/x"))
        self.assertIsNotNone(self.blocked("git push -f"))
        self.assertIsNotNone(self.blocked("git push --force-with-lease"))
        self.assertIsNotNone(self.blocked("git push origin +feature/x"))

    def test_commit_merge_on_main(self):
        self.assertIsNotNone(self.blocked("git commit -m 'x'", cwd=self.main))
        self.assertIsNotNone(self.blocked("git merge feature/x", cwd=self.main))
        self.assertIsNotNone(self.blocked("gh pr merge 3 --squash"))

    def test_secrets(self):
        self.assertIsNotNone(self.blocked("cat .env"))
        self.assertIsNotNone(self.blocked("cat ~/.config/crousandgo/.env"))
        self.assertIsNotNone(self.blocked("head -c 50 ~/.config/epiplan/tokens.json"))
        self.assertIsNotNone(self.blocked("jq . ~/.config/epiplan/session.json"))
        self.assertIsNotNone(self.blocked("grep TOKEN .env.local"))

    def test_skip_permissions(self):
        self.assertIsNotNone(self.blocked("claude --dangerously-skip-permissions"))

    def test_review_gate(self):
        self.assertIsNotNone(self.blocked("gh pr create --fill"))
        with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as t:
            t.write(json.dumps({"tool_input": {"subagent_type": "relecteur", "prompt": "relis"}}) + "\n")
        self.assertIsNone(self.blocked("gh pr create --fill", transcript=t.name))


class EffectiveDirectory(unittest.TestCase):
    """The branch is checked where the command runs (cd, git -C), not in the session cwd.

    Found 11/12: `cd ../worktree && git commit` was blocked because the session sat on main.
    """

    @classmethod
    def setUpClass(cls):
        cls.main = make_repo("main")
        cls.feature = make_repo("feature/x")

    def test_cd_into_feature_worktree_is_allowed(self):
        self.assertIsNone(garde.verdict(f"cd {self.feature} && git commit -m 'x'", self.main, ""))

    def test_git_dash_c_feature_is_allowed(self):
        self.assertIsNone(garde.verdict(f"git -C {self.feature} commit -m 'x'", self.main, ""))

    def test_cd_into_main_is_blocked(self):
        self.assertIsNotNone(garde.verdict(f"cd {self.main} && git commit -m 'x'", self.feature, ""))

    def test_git_dash_c_main_is_blocked(self):
        self.assertIsNotNone(garde.verdict(f"git -C {self.main} push", self.feature, ""))

    def test_relative_cd(self):
        parent, name = os.path.split(self.feature)
        self.assertIsNone(garde.verdict(f"cd {name} && git commit -m 'x'", parent, ""))


class Bypasses(unittest.TestCase):
    """Bypasses found by the relecteur agent on 11/12 (fix/garde-git-cd). All must be blocked."""

    @classmethod
    def setUpClass(cls):
        cls.main = make_repo("main")
        cls.feature = make_repo("feature/x")

    def assertBlocked(self, cmd, cwd):
        self.assertIsNotNone(garde.verdict(cmd, cwd, ""), cmd)

    def test_failed_or_unverifiable_cd_from_main(self):
        for cmd in [
            "cd /nonexistent; git commit -m x",
            "cd /nonexistent; git push",
            f"X={self.main}; cd $X; git commit -m x",
            f"cd {self.feature}; cd -; git commit -m x",
            f"cd {self.feature} | true; git commit -m x",
            "cd /nonexistent || git commit -m x",
        ]:
            with self.subTest(cmd=cmd):
                self.assertBlocked(cmd, self.main)

    def test_cd_options_to_main_from_feature(self):
        for cmd in [f"cd -P {self.main} && git commit -m x", f"cd -- {self.main} && git commit -m x",
                    f"pushd {self.main} && git commit -m x"]:
            with self.subTest(cmd=cmd):
                self.assertBlocked(cmd, self.feature)

    def test_single_ampersand(self):
        self.assertBlocked("true & git push origin main", self.feature)

    def test_git_dir_overrides(self):
        for cmd in [f"GIT_DIR={self.main}/.git git commit -m x",
                    f"git --git-dir={self.main}/.git --work-tree={self.main} commit -m x"]:
            with self.subTest(cmd=cmd):
                self.assertBlocked(cmd, self.feature)

    def test_switch_to_main_then_mutate(self):
        self.assertBlocked("git checkout main && git commit -m x", self.feature)
        self.assertBlocked("git switch main && git push", self.feature)

    def test_git_dir_resolution_is_exact(self):
        base = tempfile.mkdtemp()
        os.mkdir(os.path.join(base, "sub"))
        self.assertEqual(garde.git_dir(["git", "-C", "sub", "status"], base), os.path.join(base, "sub"))
        self.assertEqual(garde.git_dir(["git", "status"], base), base)
        self.assertIsNone(garde.git_dir(["git", "-C", "missing", "status"], base))
        self.assertIsNone(garde.git_dir(["git", "-C", "$X", "status"], base))

    def test_skip_flag_only_on_claude(self):
        flag = "--dangerously-" + "skip-permissions"
        self.assertIsNotNone(garde.verdict(f"claude {flag}", self.feature, ""))
        self.assertIsNotNone(garde.verdict(f"npx claude -p hi {flag}", self.feature, ""))
        # found 11/12: the hook blocked a patch script that merely contained the flag text
        self.assertIsNone(garde.verdict(f"echo '{flag}' > notes.txt", self.feature, ""))

    def test_stdout_redirect_is_not_a_separator(self):
        self.assertIsNone(garde.verdict("npm test 2>&1 | tail -5", self.feature, ""))


class SecondReview(unittest.TestCase):
    """Second relecteur pass on 11/12 (commit 000a19a): bypasses and false positives."""

    @classmethod
    def setUpClass(cls):
        cls.main = make_repo("main")
        cls.feature = make_repo("feature/x")
        cls.flag = "--dangerously-" + "skip-permissions"

    def test_bypasses_blocked(self):
        cases = [
            (f"pushd {self.feature} && popd && git commit -m x", self.main),
            (f"bash -c 'claude {self.flag}'", self.feature),
            (f"npx @anthropic-ai/claude-code {self.flag}", self.feature),
            ("claude --permission-mode bypassPermissions", self.feature),
            ("claude --permission-mode=bypassPermissions", self.feature),
            ("X=/tmp; git -C $X commit -m x", self.feature),
            (f"(cd {self.main} && git commit -m x)", self.feature),
            (f"{{ cd {self.main} && git commit -m x; }}", self.feature),
            ("/usr/bin/git commit -m x", self.main),
            ("exec git commit -m x", self.main),
            ("if true; then git commit -m x; fi", self.main),
            (f"bash -c 'cd {self.main} && git commit -m x'", self.feature),
            ("eval git commit -m x", self.main),
            ("git push --all", self.feature),
            ("git push origin --mirror", self.feature),
        ]
        for cmd, cwd in cases:
            with self.subTest(cmd=cmd):
                self.assertIsNotNone(garde.verdict(cmd, cwd, ""), cmd)

    def test_false_positives_allowed(self):
        heredoc = "cat > notes.md <<'EOF'\ncd /nope; git commit -m x\nEOF\ngit status"
        for cmd in [
            "git switch -c feat/y main && git commit -m x",
            "git checkout -b feat/y main && git commit -m x",
            "git checkout main -- README.md && git commit -m x",
            "git commit -m 'fix; cd foo' && git push -u origin feature/x",
            heredoc,
        ]:
            with self.subTest(cmd=cmd):
                self.assertIsNone(garde.verdict(cmd, self.feature, ""), cmd)


class Allows(unittest.TestCase):
    """False positives the workshop warns about: they must pass."""

    @classmethod
    def setUpClass(cls):
        cls.feature = make_repo("feature/x")

    def allowed(self, cmd):
        return garde.verdict(cmd, self.feature, "")

    def test_normal_work(self):
        for cmd in [
            "git status",
            "git push -u origin feature/x",
            "git commit -m 'feat: x'",
            "git log --oneline main..HEAD",
            "git diff main...HEAD",
            "npm test",
            "cat .env.example",
            "echo 'gh pr create' > notes.txt",
            "grep -r main src/",
            "ls ~/.config/epiplan",
        ]:
            with self.subTest(cmd=cmd):
                self.assertIsNone(self.allowed(cmd))


class EndToEnd(unittest.TestCase):
    def run_hook(self, cmd):
        payload = json.dumps({"tool_input": {"command": cmd}, "cwd": tempfile.gettempdir()})
        return subprocess.run([sys.executable, HOOK], input=payload, capture_output=True, text=True)

    def test_exit_codes(self):
        blocked = self.run_hook("git push origin main")
        self.assertEqual(blocked.returncode, 2)
        self.assertIn("garde-git", blocked.stderr)
        self.assertEqual(self.run_hook("git status").returncode, 0)


if __name__ == "__main__":
    unittest.main()
