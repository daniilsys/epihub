import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import type { CanUseTool, Options } from '@anthropic-ai/claude-agent-sdk';
import { ask, runAgent, type AgentQuery } from '../src/agent.ts';
import { loadConfig, type Config } from '../src/config.ts';

const config: Config = {
  version: 1,
  connectors: {
    agenda: { domain: 'planning', command: './agenda', args: ['--stdio'], cwd: 'work', env: ['EXTRA'], setEnv: { ENABLED: '1' } },
    cantine: { domain: 'crous', command: 'node', args: ['fake.mjs'], env: ['MISSING'] },
  },
};

function terminal() {
  const input = new PassThrough();
  const output = new PassThrough();
  const error = new PassThrough();
  let stdout = '';
  let stderr = '';
  output.on('data', chunk => { stdout += chunk.toString(); });
  error.on('data', chunk => { stderr += chunk.toString(); });
  return { input, output, error, isTTY: false, stdout: () => stdout, stderr: () => stderr };
}

const permission: Parameters<CanUseTool>[2] = {
  signal: new AbortController().signal,
  toolUseID: 'fictif',
  requestId: 'fictif',
};

it('formats an invalid configuration without displaying its contents', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'epihub-agent-config-'));
  const filename = join(dir, 'config.json');
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await writeFile(filename, 'x-donnée-fictive');
    expect(await ask(['Test ?', '--config', filename])).toBe(1);
    expect(stderr).toHaveBeenCalledExactlyOnceWith('Configuration : erreur : JSON invalide');
  } finally {
    stderr.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it('configures an isolated query and routes each simulated tool call through policy', async () => {
  const dir = join(tmpdir(), 'epihub-fictif');
  const tty = terminal();
  const env = { PATH: '/bin', HOME: '/faux', EXTRA: 'fictif', SECRET: 'a-exclure' };
  let options: Options | undefined;
  let prompt: string | undefined;
  const query: AgentQuery = vi.fn(request => {
    ({ options, prompt } = request);
    return {
      async *[Symbol.asyncIterator]() {
        expect(await options!.canUseTool!('mcp__agenda__my_schedule', {}, permission)).toMatchObject({ behavior: 'allow' });
        for (const name of ['mcp__agenda__register_event', 'mcp__agenda__absent', 'mcp__cantine__order_menu', 'Bash', 'Agent', 'mcp__inconnu__x']) {
          expect(await options!.canUseTool!(name, {}, permission), name).toMatchObject({ behavior: 'deny' });
        }
      },
    };
  });

  expect(await runAgent('Mon planning ?', config, dir, { query, env, terminal: tty })).toBe(0);
  expect(query).toHaveBeenCalledOnce();
  expect(prompt).toBe('Mon planning ?');
  expect(options).toMatchObject({
    tools: [],
    settingSources: [],
    skills: [],
    persistSession: false,
    strictMcpConfig: true,
    model: 'sonnet',
    maxTurns: 12,
    canUseTool: expect.any(Function),
  });
  expect(options).not.toHaveProperty('allowedTools');
  expect(options?.systemPrompt).toEqual(expect.stringContaining('Teams'));
  expect(Object.keys(options?.mcpServers ?? {})).toEqual(['agenda', 'cantine']);

  const launch = (name: string) => {
    const server = options?.mcpServers?.[name];
    expect(server).toMatchObject({ type: 'stdio' });
    if (server?.type !== 'stdio') throw new Error('Expected stdio server');
    return JSON.parse(Buffer.from(server.env!.EPIHUB_MCP_SPEC!, 'base64').toString('utf8'));
  };
  expect(launch('agenda')).toEqual({
    command: join(dir, 'agenda'), args: ['--stdio'], cwd: join(dir, 'work'),
    env: { PATH: '/bin', HOME: '/faux', EXTRA: 'fictif', ENABLED: '1' },
  });
  expect(launch('cantine')).toEqual({
    command: 'node', args: ['fake.mjs'], cwd: dir, env: { PATH: '/bin', HOME: '/faux' },
  });
  expect(tty.stderr()).toBe('');
});

it('passes custom agent settings and still confirms payment with --allow-pay', async () => {
  const tty = { ...terminal(), isTTY: true };
  const query: AgentQuery = ({ options }) => ({
    async *[Symbol.asyncIterator]() {
      expect(options).toMatchObject({ model: 'haiku', maxTurns: 30 });
      const first = options.canUseTool!('mcp__cantine__order_menu', { menu: 42 }, permission);
      const second = options.canUseTool!('mcp__cantine__order_menu', { menu: 43 }, permission);
      await new Promise(resolve => setImmediate(resolve));
      expect(tty.stderr()).toContain('"menu": 42');
      expect(tty.stderr()).not.toContain('"menu": 43');
      tty.input.write('oui\n');
      expect(await first).toMatchObject({ behavior: 'allow', updatedInput: { menu: 42 } });
      expect(await second).toMatchObject({ behavior: 'deny' });
    },
  });
  expect(await runAgent('Commander ?', { ...config, agent: { model: 'haiku', maxTurns: 30 } }, tmpdir(), {
    query, terminal: tty, allowPay: true,
  })).toBe(0);
});

it('validates agent settings and bounds maxTurns in the configuration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'epihub-agent-config-'));
  const path = join(dir, 'config.json');
  try {
    for (const agent of [{ maxTurns: 0 }, { maxTurns: 31 }, { maxTurns: 2.5 }, { model: '' }, { model: '   ' }]) {
      await writeFile(path, JSON.stringify({ version: 1, connectors: {}, agent }));
      await expect(loadConfig(path)).rejects.toThrow();
    }
    await writeFile(path, '{"version":1,"connectors":{},"agent":{"model":"haiku","maxTurns":30}}');
    expect((await loadConfig(path)).agent).toEqual({ model: 'haiku', maxTurns: 30 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('launches a local connector in its configured directory with only its configured environment', async () => {
  const tty = terminal();
  const dir = await mkdtemp(join(tmpdir(), 'epihub-launch-'));
  try {
    const query: AgentQuery = ({ options }) => ({
      async *[Symbol.asyncIterator]() {
        const server = options.mcpServers?.local;
        if (server?.type !== 'stdio') throw new Error('Expected stdio server');
        const result = spawnSync(server.command, server.args, {
          cwd: tmpdir(),
          env: { ...server.env, LOGNAME: 'a-exclure', ANTHROPIC_API_KEY: 'fictif' },
          encoding: 'utf8',
          timeout: 5000,
        });
        expect(result.status, result.stderr.toString()).toBe(0);
        const observed = JSON.parse(result.stdout.toString());
        // macOS adds this variable when Node initializes Core Foundation.
        if (process.platform === 'darwin') delete observed.env.__CF_USER_TEXT_ENCODING;
        expect(observed).toEqual({
          cwd: await realpath(dir),
          env: { EXTRA: '${UNEXPANDED}' },
          args: ['--exemple'],
        });
      },
    });
    const local: Config = {
      version: 1,
      connectors: { local: { domain: 'planning', command: process.execPath, args: [
        '-e', 'console.log(JSON.stringify({ cwd: process.cwd(), env: process.env, args: process.argv.slice(1) }))',
        '--', '--exemple',
      ], env: ['EXTRA'] } },
    };
    expect(await runAgent('Planning ?', local, dir, { query, env: { EXTRA: '${UNEXPANDED}' }, terminal: tty })).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('prints sanitized assistant text and reports SDK failures with a fixed message', async () => {
  const tty = terminal();
  const query: AgentQuery = () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: '\x1b[31mBonjour\nPlanning\x1b[0m\x07' }] } };
      throw new Error('Détail fictif à masquer');
    },
  });

  expect(await runAgent('Planning ?', config, tmpdir(), { query, terminal: tty })).toBe(1);
  expect(tty.stdout()).toBe('Bonjour\nPlanning\n');
  expect(tty.stderr()).toBe("Impossible d'exécuter l'agent.\n");
});

it('aborts an in-progress terminal confirmation on Ctrl-C', async () => {
  const tty = { ...terminal(), isTTY: true };
  const query: AgentQuery = ({ options }) => ({
    async *[Symbol.asyncIterator]() {
      const decision = options.canUseTool!('mcp__agenda__register_event', {}, permission);
      expect(tty.stderr()).toContain('Confirmer');
      process.emit('SIGINT');
      expect(await decision).toMatchObject({ behavior: 'deny' });
      expect(options.abortController?.signal.aborted).toBe(true);
      expect(tty.input.listenerCount('data')).toBe(0);
    },
  });
  expect(await runAgent('Inscription ?', config, tmpdir(), { query, terminal: tty })).toBe(130);
});

it('reports an unavailable connector and still prints the other connectors’ answer', async () => {
  const tty = terminal();
  const query: AgentQuery = () => ({
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'system', subtype: 'init',
        mcp_servers: [{ name: 'agenda', status: 'failed' }, { name: 'cantine', status: 'connected' }],
      };
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Menu fictif.' }] } };
    },
  });
  expect(await runAgent('Planning et menu ?', config, tmpdir(), { query, terminal: tty })).toBe(1);
  expect(tty.stderr()).toBe('agenda : indisponible (échec de connexion).\n');
  expect(tty.stdout()).toBe('Menu fictif.\n');
});

it('reports an unsuccessful SDK result even if the iterator ends normally', async () => {
  const tty = terminal();
  const query: AgentQuery = () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'result', subtype: 'error_max_turns', is_error: true };
    },
  });
  expect(await runAgent('Planning ?', config, tmpdir(), { query, terminal: tty })).toBe(1);
  expect(tty.stderr()).toBe("Impossible d'exécuter l'agent.\n");
});
