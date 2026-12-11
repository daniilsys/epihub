import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

const launcher = fileURLToPath(new URL('../src/mcp-launcher.ts', import.meta.url));

it.each([
  undefined,
  Buffer.from('not JSON').toString('base64'),
  Buffer.from('{"command":"fictif","args":[],"cwd":"/"}').toString('base64'),
])('rejects a missing or invalid launch specification without a stack trace (%s)', encoded => {
  const result = spawnSync(process.execPath, [launcher], {
    encoding: 'utf8',
    env: encoded === undefined ? {} : { EPIHUB_MCP_SPEC: encoded },
    timeout: 5000,
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('Configuration de lancement du connecteur invalide.\n');
});

function isRunning(pid: number): boolean {
  const result = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  if (result.error) throw result.error;
  const status = result.stdout.trim();
  return status !== '' && !status.startsWith('Z');
}

it.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGINT', 'EOF'] as const)(
  'stops the connector and its grandchild on %s',
  async stop => {
    const dir = await mkdtemp(join(tmpdir(), 'epihub-launch-group-'));
    const ready = join(dir, 'ready');
    const term = join(dir, 'term');
    const grandchildScript = `
      const fs = require('node:fs');
      process.on('SIGTERM', () => fs.writeFileSync(process.argv[2], 'SIGTERM'));
      setInterval(() => {}, 1000);
      fs.writeFileSync(process.argv[1], JSON.stringify([process.ppid, process.pid]));
    `;
    const connectorScript = `
      const { spawn } = require('node:child_process');
      spawn(process.execPath, ['-e', process.argv[1], '--', process.argv[2], process.argv[3]], { stdio: 'ignore' });
      process.stdin.resume();
      process.stdin.on('end', () => process.exit(0));
    `;
    const spec = {
      command: process.execPath, args: ['-e', connectorScript, '--', grandchildScript, ready, term], cwd: dir, env: {},
    };
    const child = spawn(process.execPath, [launcher], {
      env: { EPIHUB_MCP_SPEC: Buffer.from(JSON.stringify(spec)).toString('base64') },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const closed = once(child, 'close');
    let connectorPid: number | undefined;
    let grandchildPid: number | undefined;
    try {
      [connectorPid, grandchildPid] = await vi.waitFor(async () => JSON.parse(await readFile(ready, 'utf8')), { timeout: 3000 });
      expect(isRunning(connectorPid!)).toBe(true);
      expect(isRunning(grandchildPid!)).toBe(true);

      if (stop === 'EOF') child.stdin.end();
      else child.kill(stop);
      await closed;

      expect(isRunning(connectorPid!), 'connector').toBe(false);
      expect(isRunning(grandchildPid!), 'grandchild').toBe(false);
      expect(await readFile(term, 'utf8')).toBe('SIGTERM');
    } finally {
      for (const pid of [grandchildPid, connectorPid]) {
        if (pid) {
          try { process.kill(pid, 'SIGKILL'); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          }
        }
      }
      child.kill('SIGKILL');
      await closed;
      await rm(dir, { recursive: true, force: true });
    }
  },
);
