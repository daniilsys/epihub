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
