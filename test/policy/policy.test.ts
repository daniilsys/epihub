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
    if (result?.behavior === 'allow') { expect(result.updatedInput).toBeDefined(); executions++; received = result.updatedInput!; }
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
    const shown = result.displayed.split('Arguments :\n')[1]!.split('\nConfirmer ?')[0]!;
    expect(JSON.parse(shown)).toEqual(result.received);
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
  it('shows bidirectional controls in arguments as escapes and removes raw controls', async () => {
    const source = new PassThrough();
    const output = new PassThrough();
    let displayed = '';
    output.on('data', chunk => { displayed += chunk.toString(); });
    const args = { title: 'figé\u202efictif' };
    const decision = decide(write, args, { connectorDomains, allowPay: false });
    if (decision.kind !== 'confirm') throw new Error('Expected confirmation');
    const result = confirmTerminal('\u2066' + decision.preview + '\u2069', { input: source, output, isTTY: true });
    source.write('non\n');
    expect(await result).toBe(false);
    expect(displayed).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
    const shown = displayed.split('Arguments :\n')[1]!.split('\nConfirmer ?')[0]!;
    expect(JSON.parse(shown)).toEqual(args);
  });
  it('removes terminal control sequences and accepts oui', async () => {
    const source = new PassThrough(); const output = new PassThrough(); let text = '';
    output.on('data', chunk => { text += chunk.toString(); });
    const response = confirmTerminal('\u001b[31mtexte\u001b[0m\u0007', { input: source, output, isTTY: true });
    source.end('oui\n');
    expect(await response).toBe(true);
    expect(text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
    expect(text).not.toContain('[31m');
  });
});


describe('defensive SDK permission handling', () => {
  const options = (signal: AbortSignal) => ({ signal, toolUseID: 'test', requestId: 'test' });
  it('refuses an already aborted call without asking', async () => {
    const controller = new AbortController(); controller.abort(); let calls = 0;
    const canUse = makeCanUseTool({ connectorDomains, allowPay: false, confirm: async () => { calls++; return true; } });
    expect(await canUse(write, input, options(controller.signal))).toMatchObject({ behavior: 'deny' });
    expect(calls).toBe(0);
  });
  it('refuses when aborted while waiting for confirmation', async () => {
    const controller = new AbortController();
    const canUse = makeCanUseTool({ connectorDomains, allowPay: false, confirm: async () => { controller.abort(); return true; } });
    expect(await canUse(write, input, options(controller.signal))).toMatchObject({ behavior: 'deny' });
  });
  it('refuses when confirmation throws', async () => {
    const canUse = makeCanUseTool({ connectorDomains, allowPay: false, confirm: async () => { throw new Error('test'); } });
    expect(await canUse(write, input, options(new AbortController().signal))).toMatchObject({ behavior: 'deny' });
  });
  it('refuses input that cannot be serialized', async () => {
    const circular: Record<string, unknown> = {}; circular.self = circular; let calls = 0;
    const canUse = makeCanUseTool({ connectorDomains, allowPay: false, confirm: async () => { calls++; return true; } });
    expect(await canUse(write, circular, options(new AbortController().signal))).toMatchObject({ behavior: 'deny' });
    expect(calls).toBe(0);
  });
  it('uses the displayed snapshot if the original input changes while waiting', async () => {
    const mutable = { nested: { value: 'avant' } }; let preview = '';
    const canUse = makeCanUseTool({ connectorDomains, allowPay: false, confirm: async text => { preview = text; mutable.nested.value = 'après'; return true; } });
    const result = await canUse(write, mutable, options(new AbortController().signal));
    expect(result?.behavior).toBe('allow');
    if (result?.behavior !== 'allow') throw new Error('Expected allow');
    expect(result.updatedInput).toEqual({ nested: { value: 'avant' } });
    expect(JSON.parse(preview.split('Arguments :\n')[1]!)).toEqual(result.updatedInput);
  });
});

describe('terminal confirmation', () => {
  it('accepts a single oui line terminated by CRLF', async () => {
    const source = new PassThrough(); const output = new PassThrough();
    const result = confirmTerminal('test', { input: source, output, isTTY: true });
    source.write('oui\r\n');
    expect(await result).toBe(true);
    source.end();
  });
  it('rejects o', async () => {
    const source = new PassThrough(); const output = new PassThrough();
    const result = confirmTerminal('test', { input: source, output, isTTY: true });
    source.write('o\n');
    expect(await result).toBe(false);
    source.end();
  });
  it('rejects a multiline paste and does not reuse any line for the next prompt', async () => {
    const source = new PassThrough(); const output = new PassThrough();
    const first = confirmTerminal('first', { input: source, output, isTTY: true });
    source.write('oui\noui\n');
    expect(await first).toBe(false);
    const second = confirmTerminal('second', { input: source, output, isTTY: true });
    source.end();
    expect(await second).toBe(false);
  });
});
