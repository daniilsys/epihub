import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { launchSpec, type Config, type Connector } from './config.ts';

export const DEFAULT_TIMEOUT_MS = 10_000;
export const sanitize = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|[\x00-\x1f\x7f-\x9f]/g, '');
class ProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private buffer = new ReadBuffer();
  private child: ChildProcessWithoutNullStreams;
  constructor(child: ChildProcessWithoutNullStreams) { this.child = child; }
  async start() {
    this.child.stdout.on('data', (data: Buffer) => {
      try {
        this.buffer.append(data);
        let message: JSONRPCMessage | null;
        while ((message = this.buffer.readMessage()) !== null) this.onmessage?.(message);
      } catch (error) { this.onerror?.(error as Error); void this.close(); }
    });
    this.child.on('close', () => this.onclose?.());
    this.child.on('error', error => this.onerror?.(error));
  }
  async send(message: JSONRPCMessage) {
    await new Promise<void>((resolve, reject) => this.child.stdin.write(serializeMessage(message), error => error ? reject(error) : resolve()));
  }
  async close() { this.onclose?.(); }
}
export type Diagnostic = { name: string; count?: number; error?: string };
async function run(name: string, connector: Connector, configDir: string, timeout: number): Promise<Diagnostic> {
  const spec = launchSpec(connector, configDir, process.env);
  const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, detached: true, stdio: 'pipe' });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 8192) stderr += chunk.toString().slice(0, 8192 - stderr.length); });
  const startupError = new Promise<never>((_, reject) => child.once('error', reject));
  const exited = new Promise<void>(resolve => { child.once('close', () => resolve()); child.once('error', () => resolve()); });
  const client = new Client({ name: 'epihub', version: '1.0.0' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const operation = (async () => {
      await client.connect(new ProcessTransport(child));
      let cursor: string | undefined;
      let count = 0;
      do {
        const page = await client.listTools(cursor ? { cursor } : {});
        count += page.tools.length;
        cursor = page.nextCursor;
      } while (cursor);
      return count;
    })();
    const count = await Promise.race([startupError, operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`délai dépassé (${timeout} ms)`)), timeout); })]);
    return { name, count };
  } catch (error) {
    return { name, error: sanitize(`${error instanceof Error ? error.message : String(error)}${stderr ? ` : ${stderr}` : ''}`) };
  } finally {
    if (timer) clearTimeout(timer);
    const signal = (sig: NodeJS.Signals) => { if (child.pid) { try { process.kill(-child.pid, sig); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } } };
    signal('SIGTERM');
    const kill = setTimeout(() => signal('SIGKILL'), 100);
    await exited;
    // The group may outlive its leader, so always send the final signal.
    signal('SIGKILL');
    clearTimeout(kill);
    await client.close().catch(() => {});
  }
}
export async function diagnose(config: Config, configDir: string, timeout = DEFAULT_TIMEOUT_MS): Promise<Diagnostic[]> {
  const entries = Object.entries(config.connectors);
  const results = await Promise.allSettled(entries.map(([name, connector]) => run(name, connector, configDir, timeout)));
  return results.map((result, index) => result.status === 'fulfilled' ? result.value : { name: entries[index]![0], error: sanitize(String(result.reason)) });
}
