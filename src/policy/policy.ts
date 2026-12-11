import { registry } from './registry.ts';
import type { Domain } from './registry.ts';

export type Context = { connectorDomains: Readonly<Record<string, Domain>>; allowPay: boolean };
export type Decision = { kind: 'allow' } | { kind: 'confirm'; preview: string } | { kind: 'deny'; reason: string };

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, sorted(item)]));
  }
  return value;
}

export function decide(toolName: string, input: Record<string, unknown>, ctx: Context): Decision {
  const match = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (!match) return { kind: 'deny', reason: 'Outil intégré ou nom MCP invalide : accès refusé.' };
  const connector = match[1]!;
  const tool = match[2]!;
  if (!Object.hasOwn(ctx.connectorDomains, connector)) return { kind: 'deny', reason: 'Connecteur inconnu : accès refusé.' };
  const key = `${ctx.connectorDomains[connector]}/${tool}`;
  if (!Object.hasOwn(registry, key)) return { kind: 'deny', reason: 'Outil absent du registre : accès refusé.' };
  const classification = registry[key];
  if (classification === 'read') return { kind: 'allow' };
  if (classification === 'pay' && !ctx.allowPay) return { kind: 'deny', reason: 'Paiement refusé sans --allow-pay.' };
  return { kind: 'confirm', preview: `Connecteur : ${connector}\nOutil : ${tool}\nArguments :\n${JSON.stringify(sorted(input), null, 2)}` };
}
