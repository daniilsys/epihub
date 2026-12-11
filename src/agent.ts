import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type {
  McpStdioServerConfig,
  Options,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKSystemMessage,
} from '@anthropic-ai/claude-agent-sdk';
import {
  configDirectory,
  defaultConfigPath,
  DEFAULT_AGENT_MAX_TURNS,
  DEFAULT_AGENT_MODEL,
  launchSpec,
  loadConfig,
  type Config,
} from './config.ts';
import { makeCanUseTool } from './policy/can-use-tool.ts';
import { confirmTerminal } from './policy/confirm.ts';
import { SYSTEM_PROMPT } from './prompt.ts';
import { sanitize } from './registry.ts';

type AgentMessage =
  | { type: 'assistant'; message: Pick<SDKAssistantMessage['message'], 'content'>; error?: SDKAssistantMessage['error'] }
  | Pick<SDKResultMessage, 'type' | 'subtype' | 'is_error'>
  | Pick<SDKSystemMessage, 'type' | 'subtype' | 'mcp_servers'>;

export type AgentQuery = (request: { prompt: string; options: Options }) => AsyncIterable<AgentMessage | { type: string }>;

type Terminal = { input: Readable; output: Writable; error: Writable; isTTY: boolean };
type AgentRuntime = { query: AgentQuery; allowPay?: boolean; env?: NodeJS.ProcessEnv; terminal?: Terminal };

const launcher = fileURLToPath(new URL('./mcp-launcher.ts', import.meta.url));

function write(stream: Writable, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(line + '\n', error => error ? reject(error) : resolve());
  });
}

function mcpServer(spec: ReturnType<typeof launchSpec>): McpStdioServerConfig {
  // The SDK's stdio definition has no cwd. Pass the original launch spec to a
  // local launcher, using an env value so connector credentials stay off argv.
  return {
    type: 'stdio',
    command: process.execPath,
    args: [launcher],
    env: { EPIHUB_MCP_SPEC: Buffer.from(JSON.stringify(spec)).toString('base64') },
    alwaysLoad: true,
  };
}

export async function runAgent(question: string, config: Config, configDir: string, runtime: AgentRuntime): Promise<number> {
  const {
    query,
    allowPay = false,
    env = process.env,
    terminal = { input: process.stdin, output: process.stdout, error: process.stderr, isTTY: process.stdin.isTTY === true },
  } = runtime;
  const connectors = Object.entries(config.connectors);
  const abortController = new AbortController();
  const interrupt = () => abortController.abort();
  let confirming = false;

  const policy = makeCanUseTool({
    connectorDomains: Object.fromEntries(connectors.map(([name, connector]) => [name, connector.domain])),
    allowPay,
    confirm: async (preview, signal) => {
      // Only one call may read from the terminal at a time.
      if (confirming) return false;
      confirming = true;
      try {
        return await confirmTerminal(
          preview,
          { input: terminal.input, output: terminal.error, isTTY: terminal.isTTY },
          signal,
        );
      } finally {
        confirming = false;
      }
    },
  });

  process.on('SIGINT', interrupt);
  try {
    let unavailable = false;
    const messages = query({
      prompt: question,
      options: {
        abortController,
        canUseTool: (name, input, context) => policy(name, input, {
          ...context,
          signal: AbortSignal.any([context.signal, abortController.signal]),
        }),
        mcpServers: Object.fromEntries(connectors.map(([name, connector]) => [name, mcpServer(launchSpec(connector, configDir, env))])),
        strictMcpConfig: true,
        mcpServersDelivery: 'initialize',
        tools: [],
        permissionMode: 'default',
        settingSources: [],
        skills: [],
        settings: { disableAllHooks: true, autoMemoryEnabled: false, permissions: { ask: ['mcp__*'] } },
        persistSession: false,
        model: config.agent?.model ?? DEFAULT_AGENT_MODEL,
        maxTurns: config.agent?.maxTurns ?? DEFAULT_AGENT_MAX_TURNS,
        systemPrompt: SYSTEM_PROMPT,
      },
    });

    for await (const event of messages) {
      if (abortController.signal.aborted) continue;
      if (event.type === 'assistant' && 'message' in event) {
        if (event.error) throw new Error();
        const text = event.message.content.flatMap(block => block.type === 'text' ? [block.text] : []);
        const clean = sanitize(text.join('\n'), true);
        if (clean) await write(terminal.output, clean);
      }
      if (event.type === 'result' && 'subtype' in event && (event.is_error || event.subtype !== 'success')) {
        throw new Error();
      }
      if (event.type === 'system' && 'mcp_servers' in event && event.subtype === 'init') {
        const statuses = new Map(event.mcp_servers.map(server => [server.name, server.status]));
        for (const [name] of connectors) {
          const status = statuses.get(name);
          if (status === 'connected') continue;
          unavailable = true;
          const reason = status === 'needs-auth' ? 'authentification requise'
            : status === 'disabled' ? 'désactivé'
            : status === 'pending' ? 'connexion non établie'
            : 'échec de connexion';
          await write(terminal.error, `${sanitize(name)} : indisponible (${reason}).`);
        }
      }
    }
    return abortController.signal.aborted ? 130 : unavailable ? 1 : 0;
  } catch {
    if (abortController.signal.aborted) return 130;
    await write(terminal.error, "Impossible d'exécuter l'agent.");
    return 1;
  } finally {
    abortController.abort();
    process.off('SIGINT', interrupt);
  }
}

export async function ask(argv: string[]): Promise<number> {
  let path = defaultConfigPath();
  let allowPay = false;
  let question: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--config') {
      const value = argv[++i];
      if (!value || value.startsWith('-')) {
        console.error('Option --config : fichier manquant');
        return 1;
      }
      path = value;
    } else if (arg === '--allow-pay') {
      allowPay = true;
    } else if (arg.startsWith('-')) {
      console.error(`Option inconnue : ${sanitize(arg)}`);
      return 2;
    } else if (question !== undefined) {
      console.error("Placez la question entre guillemets.");
      return 2;
    } else {
      question = arg;
    }
  }
  if (!question?.trim()) {
    console.error('Usage : epihub ask "<question>" [--config <fichier>] [--allow-pay]');
    return 2;
  }

  let config: Config;
  try {
    config = await loadConfig(path);
  } catch (error) {
    console.error(`Configuration : erreur : ${sanitize(error instanceof Error ? error.message : String(error))}`);
    return 1;
  }
  return runAgent(question, config, configDirectory(path), {
    allowPay,
    query: async function* (request) {
      const { query } = await import('@anthropic-ai/claude-agent-sdk');
      if (!request.options.abortController?.signal.aborted) yield* query(request);
    },
  });
}
