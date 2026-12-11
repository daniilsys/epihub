import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { launchSpec, type Config, type Connector } from './config.ts';

export const DEFAULT_TIMEOUT_MS = 10_000;
export const sanitize = (text: string, preserveNewlines = false) => text.replace(
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][\s\S]*?(?:\x07|\x1b\\)|[@-_])|[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
  sequence => preserveNewlines && sequence === '\n' ? sequence : '',
);
class ProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private buffer = new ReadBuffer();
  private child: ChildProcessWithoutNullStreams;
  private fail: (reason: string) => void;
  constructor(child: ChildProcessWithoutNullStreams, fail: (reason: string) => void) { this.child = child; this.fail = fail; }
  async start() {
    this.child.stdout.on('data', (data: Buffer) => {
      try {
        this.buffer.append(data);
        let message: JSONRPCMessage | null;
        while ((message = this.buffer.readMessage()) !== null) this.onmessage?.(message);
      } catch { this.fail('réponse invalide'); }
    });
    this.child.once('exit', () => this.onclose?.());
  }
  async send(message: JSONRPCMessage) {
    await new Promise<void>((resolve, reject) => this.child.stdin.write(serializeMessage(message), error => error ? reject(new Error('échec au démarrage')) : resolve()));
  }
  async close() { this.onclose?.(); }
}
export type Diagnostic = { name: string; count?: number; error?: string };
export type ConnectorOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

/** Launch one MCP connector in its own process group, run `operationFn`, and always clean up. */
export async function withConnectorClient<T>(
  connector: Connector,
  configDir: string,
  timeout: number,
  operationFn: (client: Client) => Promise<ConnectorOutcome<T>>,
): Promise<ConnectorOutcome<T>> {
  const spec = launchSpec(connector, configDir, process.env);
  const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, detached: true, stdio: 'pipe' });
  let stderr = '';
  let fail!: (reason: string) => void;
  const failure = new Promise<never>((_, reject) => { fail = reason => reject(new Error(reason)); });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', () => fail('échec au démarrage'));
  child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 8192) stderr += chunk.toString().slice(0, 8192 - stderr.length); });
  const exited = new Promise<void>(resolve => {
    child.once('exit', (code) => { fail(code === null ? 'échec au démarrage' : `connexion fermée (code ${code})`); resolve(); });
    child.once('error', (error: NodeJS.ErrnoException) => { fail(error.code === 'ENOENT' ? 'commande introuvable' : 'échec au démarrage'); resolve(); });
  });
  const client = new Client({ name: 'epihub', version: '1.0.0' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const operation = (async () => {
      try {
        await client.connect(new ProcessTransport(child, fail));
        return await operationFn(client);
      } catch { throw new Error('réponse invalide'); }
    })();
    return await Promise.race([failure, operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`délai dépassé (${timeout} ms)`)), timeout); })]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'échec au démarrage';
    return { ok: false, error: reason };
  } finally {
    if (timer) clearTimeout(timer);
    const signal = (sig: NodeJS.Signals) => { if (child.pid) { try { process.kill(-child.pid, sig); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } } };
    signal('SIGTERM');
    const kill = new Promise<void>(resolve => setTimeout(() => { signal('SIGKILL'); resolve(); }, 100));
    await Promise.all([exited, kill]);
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
    await client.close().catch(() => {});
  }
}

async function run(name: string, connector: Connector, configDir: string, timeout: number): Promise<Diagnostic> {
  const outcome = await withConnectorClient(connector, configDir, timeout, async (client) => {
    let cursor: string | undefined;
    let count = 0;
    do {
      const page = await client.listTools(cursor ? { cursor } : {});
      count += page.tools.length;
      cursor = page.nextCursor;
    } while (cursor);
    return { ok: true, value: count };
  });
  return outcome.ok ? { name, count: outcome.value } : { name, error: outcome.error };
}
export async function diagnose(config: Config, configDir: string, timeout = DEFAULT_TIMEOUT_MS): Promise<Diagnostic[]> {
  const entries = Object.entries(config.connectors);
  const results = await Promise.allSettled(entries.map(([name, connector]) => run(name, connector, configDir, timeout)));
  return results.map((result, index) => result.status === 'fulfilled' ? result.value : { name: entries[index]![0], error: 'échec au démarrage' });
}
