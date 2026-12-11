import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { decide } from './policy.ts';
import type { Context } from './policy.ts';

export function makeCanUseTool(options: Context & { confirm: (preview: string, signal: AbortSignal) => Promise<boolean> }): CanUseTool {
  return async (toolName, input, { signal }) => {
    if (signal.aborted) return { behavior: 'deny', message: 'Appel annulé.' };
    let snapshot: Record<string, unknown>;
    try {
      snapshot = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
    } catch {
      return { behavior: 'deny', message: 'Arguments impossibles à afficher : accès refusé.' };
    }
    const decision = decide(toolName, snapshot, options);
    if (decision.kind === 'deny') return { behavior: 'deny', message: decision.reason };
    if (decision.kind === 'confirm') {
      let accepted = false;
      try { accepted = await options.confirm(decision.preview, signal); } catch { return { behavior: 'deny', message: 'Confirmation impossible : accès refusé.' }; }
      if (!accepted || signal.aborted) return { behavior: 'deny', message: 'Confirmation refusée ou appel annulé.' };
    }
    return { behavior: 'allow', updatedInput: snapshot };
  };
}
