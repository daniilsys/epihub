import { describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { decide } from '../../src/policy/policy.ts';
import { confirmTerminal } from '../../src/policy/confirm.ts';
import { makeCanUseTool } from '../../src/policy/can-use-tool.ts';

const connectorDomains = { plan: 'planning', food: 'crous', school: 'intranet', chat: 'teams' } as const;
const input = { z: 2, a: { y: 1, b: 'valeur' } };
const write = 'mcp__plan__register_event';

describe('policy', () => {
  it('classifies known tools and rejects unknown and built-in tools', () => {
    expect(decide('mcp__plan__list_events', {}, { connectorDomains, allowPay: false })).toEqual({ kind: 'allow' });
    for (const name of ['Bash', 'Write', 'Agent', 'mcp__missing__list_events', 'mcp__plan__unknown', 'mcp__plan__toString']) {
      expect(decide(name, {}, { connectorDomains, allowPay: false }).kind).toBe('deny');
    }
    expect(decide(write, input, { connectorDomains, allowPay: false })).toEqual({ kind: 'confirm', preview: expect.stringContaining('"a": {\n    "b": "valeur",\n    "y": 1\n  }') });
    expect(decide('mcp__food__order_menu', {}, { connectorDomains, allowPay: false }).kind).toBe('deny');
    expect(decide('mcp__food__order_menu', {}, { connectorDomains, allowPay: true }).kind).toBe('confirm');
  });
});

describe('SDK-like executor', () => {
  async function run(name: string, answer: string | null, tty = true, allowPay = false) {
    const source = new PassThrough();
    const output = new PassThrough();
    let displayed = '';
    output.on('data', chunk => { displayed += chunk.toString(); });
    let questions = 0;
    let executions = 0;
    let received: Record<string, unknown> | undefined;
    const canUse = makeCanUseTool({ connectorDomains, allowPay, confirm: async preview => {
      questions++;
      expect(executions).toBe(0);
      const promise = confirmTerminal(preview, { input: source, output, isTTY: tty });
      if (answer !== null) source.write(answer + '\n');
      source.end();
      return promise;
    } });
    const result = await canUse(name, input, { signal: new AbortController().signal, toolUseID: 'test', requestId: 'test' });
    if (result?.behavior === 'allow') { executions++; received = result.updatedInput ?? input; }
    return { questions, executions, received, displayed };
  }
  it('executes a read without a question', async () => {
    expect(await run('mcp__plan__list_events', null)).toMatchObject({ questions: 0, executions: 1, received: input });
  });
  it.each([['non', true], [null, true], ['oui', false]] as const)('does not execute a write for %s with tty %s', async (answer, tty) => {
    expect((await run(write, answer, tty)).executions).toBe(0);
  });
  it('executes exactly once with the displayed arguments after yes', async () => {
    const result = await run(write, ' OuI ');
    expect(result).toMatchObject({ questions: 1, executions: 1, received: input });
    expect(result.displayed).toContain('"b": "valeur"');
    expect(result.displayed).toContain('"z": 2');
  });
  it('gates payments and rejects built-ins and unknown tools', async () => {
    expect(await run('mcp__food__order_menu', 'oui')).toMatchObject({ questions: 0, executions: 0 });
    expect(await run('mcp__food__order_menu', 'non', true, true)).toMatchObject({ questions: 1, executions: 0 });
    expect(await run('mcp__food__order_menu', 'oui', true, true)).toMatchObject({ questions: 1, executions: 1 });
    for (const name of ['Bash', 'Write', 'Agent', 'mcp__plan__unknown']) expect((await run(name, 'oui')).executions).toBe(0);
  });
  it('rejects an unterminated answer at EOF and Ctrl-C', async () => {
    for (const answer of ['oui', '\u0003']) {
      const source = new PassThrough(); const output = new PassThrough();
      const result = confirmTerminal('test', { input: source, output, isTTY: true });
      source.end(answer);
      expect(await result).toBe(false);
    }
  });
  it('removes terminal control sequences and accepts only oui or o', async () => {
    const source = new PassThrough(); const output = new PassThrough(); let text = '';
    output.on('data', chunk => { text += chunk.toString(); });
    const response = confirmTerminal('\u001b[31mtexte\u001b[0m\u0007', { input: source, output, isTTY: true });
    source.end('o\n');
    expect(await response).toBe(true);
    expect(text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
    expect(text).not.toContain('[31m');
  });
});
