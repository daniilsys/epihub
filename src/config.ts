import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

const connectorSchema = z.object({
  domain: z.enum(['planning', 'intranet', 'crous', 'teams', 'style']),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  cwd: z.string().optional(),
  env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
  setEnv: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/).refine(name => name !== 'PATH' && name !== 'HOME'), z.string().max(1024)).optional(),
}).strict();
export const DEFAULT_AGENT_MODEL = 'sonnet';
export const DEFAULT_AGENT_MAX_TURNS = 12;

const agentSchema = z.object({
  model: z.string().trim().min(1).max(128).optional(),
  maxTurns: z.number().int().min(1).max(30).optional(),
}).strict();
const configSchema = z.object({
  version: z.literal(1),
  connectors: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), connectorSchema),
  agent: agentSchema.optional(),
}).strict();
export type Connector = z.infer<typeof connectorSchema>;
export type Config = z.infer<typeof configSchema>;
export const defaultConfigPath = () => resolve(process.env.XDG_CONFIG_HOME || resolve(homedir(), '.config'), 'epihub/config.json');
export async function loadConfig(path = defaultConfigPath()): Promise<Config> {
  return configSchema.parse(JSON.parse(await readFile(path, 'utf8')));
}
export function launchSpec(connector: Connector, configDir: string, parentEnv: NodeJS.ProcessEnv) {
  const env: Record<string, string> = {};
  for (const name of ['PATH', 'HOME', ...connector.env]) {
    const value = parentEnv[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, connector.setEnv);
  return { command: /[\\/]/.test(connector.command) ? resolve(configDir, connector.command) : connector.command,
    args: connector.args, cwd: connector.cwd ? resolve(configDir, connector.cwd) : resolve(configDir), env };
}
export const configDirectory = (path: string) => dirname(resolve(path));

/** Format a config loading/validation error without exposing file contents or values. */
export function formatConfigError(error: unknown): string {
  if (error instanceof z.ZodError) {
    const fields = [...new Set(
      error.issues
        .map(issue => issue.path.map(String).join('.'))
        .filter(Boolean)
        .map(field => field.replace(/[^a-zA-Z0-9_.-]/g, '')),
    )].slice(0, 5);
    return fields.length > 0 ? `configuration invalide (${fields.join(', ')})` : 'configuration invalide';
  }
  if (error instanceof SyntaxError) return 'JSON invalide';
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return 'lecture impossible';
  }
  return 'configuration invalide';
}
