import { spawn } from 'node:child_process';
import { z } from 'zod';

const processString = z.string().regex(/^[^\0]*$/);
const launchSchema = z.strictObject({
  command: processString.min(1),
  args: z.array(processString),
  cwd: processString.min(1),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), processString),
});

function readSpec(encoded: string | undefined) {
  if (!encoded) return undefined;
  try {
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) return undefined;
    return launchSchema.parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    return undefined;
  }
}

function launch(spec: z.infer<typeof launchSchema>) {
  const { command, args, cwd, env } = spec;
  // An explicit env replaces the environment inherited by the SDK's stdio launcher.
  const child = spawn(command, args, { cwd, env, detached: true, stdio: 'inherit', windowsHide: true });
  let stopping = false;
  let forceExit: ReturnType<typeof setTimeout> | undefined;

  function signalGroup(signal: NodeJS.Signals): boolean {
    if (!child.pid) return false;
    if (process.platform === 'win32') return child.kill(signal);
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
      throw error;
    }
  }

  function removeSignalHandlers() {
    process.off('SIGINT', stopGroup);
    process.off('SIGTERM', stopGroup);
  }

  function stopGroup() {
    if (stopping) return;
    stopping = true;
    if (!signalGroup('SIGTERM')) {
      removeSignalHandlers();
      return;
    }
    // A wrapper can exit before its descendants. Keep the escalation timer
    // running even after Node reports that the connector process closed.
    forceExit = setTimeout(() => {
      signalGroup('SIGKILL');
      removeSignalHandlers();
    }, 500);
  }

  process.on('SIGINT', stopGroup);
  process.on('SIGTERM', stopGroup);
  child.once('error', () => {
    clearTimeout(forceExit);
    removeSignalHandlers();
    console.error('Impossible de démarrer le connecteur.');
    process.exitCode = 1;
  });
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
    stopGroup();
  });
}

const spec = readSpec(process.env.EPIHUB_MCP_SPEC);
if (spec) {
  launch(spec);
} else {
  console.error('Configuration de lancement du connecteur invalide.');
  process.exitCode = 1;
}
