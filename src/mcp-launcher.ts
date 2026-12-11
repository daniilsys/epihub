import { spawn } from 'node:child_process';
import type { launchSpec } from './config.ts';

const encoded = process.env.EPIHUB_MCP_SPEC ?? '';
const { command, args, cwd, env } = JSON.parse(
  Buffer.from(encoded, 'base64').toString('utf8'),
) as ReturnType<typeof launchSpec>;

// An explicit env replaces the environment inherited by the SDK's stdio launcher.
const child = spawn(command, args, { cwd, env, stdio: 'inherit', windowsHide: true });
let forceExit: ReturnType<typeof setTimeout> | undefined;
function terminate(signal: NodeJS.Signals) {
  child.kill(signal);
  forceExit ??= setTimeout(() => child.kill('SIGKILL'), 500);
}
const onInterrupt = () => terminate('SIGINT');
const onTerminate = () => terminate('SIGTERM');

process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);
child.once('error', () => { process.exitCode = 1; });
child.once('close', (code) => {
  clearTimeout(forceExit);
  process.off('SIGINT', onInterrupt);
  process.off('SIGTERM', onTerminate);
  process.exitCode = code ?? 1;
});
