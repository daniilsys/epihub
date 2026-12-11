import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateBrief } from '../src/brief.ts';
import type { Config } from '../src/config.ts';

const fixturesDir = resolve('test/fixtures');
const briefServer = resolve('test/fixtures/brief-server.mjs');
const fixedClock = () => new Date('2026-12-11T07:30:00Z');

describe('brief', () => {
  it('renders all four sections with fixed clock, logs exact MCP requests, and sanitizes text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-calls-'));
    const callLog = join(dir, 'calls.jsonl');
    const prevCallLog = process.env.CALL_LOG;
    process.env.CALL_LOG = callLog;
    try {
      const config: Config = {
        version: 1,
        connectors: {
          planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning'], env: ['CALL_LOG'] },
          intranet: { domain: 'intranet', command: 'node', args: [briefServer, 'intranet'], env: ['CALL_LOG'] },
          crous: { domain: 'crous', command: 'node', args: [briefServer, 'crous'], env: ['CALL_LOG'] },
          teams: { domain: 'teams', command: 'node', args: [briefServer, 'teams'], env: ['CALL_LOG'] },
        },
      };

      const result = await generateBrief(config, fixturesDir, {
        now: fixedClock,
        timeoutMs: 2000,
      });

      expect(result.hasUnavailable).toBe(false);
      expect(result.output).toBe(
        [
          'Point du jour - vendredi 11 décembre 2026',
          '',
          'Planning :',
          '- 09:00-11:00 [G-MUL-100] Kick-off MyHunter',
          '- 14:00-15:30 [B-CPE-100] Follow-up Organized',
          '',
          'Moulinette :',
          '- MyHunter (G-MUL-100) : 18/20 (90%)',
          '- Organized (B-CPE-100) : 12/12 (100%)',
          '',
          'Crous :',
          '- Midi : Poulet basquaise, Riz / Pates pesto',
          '- Soir : Soupe de legumes',
          '',
          'Teams : 3 conversations non lues (2 MP, 1 canal)',
        ].join('\n'),
      );
      expect(result.output).not.toContain('\u001b');

      const calls = readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(calls).toHaveLength(4);
      expect(calls).toEqual(
        expect.arrayContaining([
          { mode: 'planning', name: 'my_schedule', arguments: { start: '2026-12-11', end: '2026-12-12' } },
          { mode: 'intranet', name: 'epitech_moulinette_results', arguments: { limit: 5 } },
          { mode: 'crous', name: 'get_week_menu', arguments: { days: 1 } },
          { mode: 'teams', name: 'teams_epitech_unread', arguments: {} },
        ]),
      );
    } finally {
      if (prevCallLog === undefined) delete process.env.CALL_LOG;
      else process.env.CALL_LOG = prevCallLog;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses Europe/Paris date at 00:30 Paris when UTC is still the previous day', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-tz-'));
    const callLog = join(dir, 'calls.jsonl');
    const prevCallLog = process.env.CALL_LOG;
    process.env.CALL_LOG = callLog;
    try {
      const config: Config = {
        version: 1,
        connectors: {
          planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning'], env: ['CALL_LOG'] },
        },
      };
      // 2026-12-10T23:30:00Z is 2026-12-11T00:30:00+01:00 in Europe/Paris.
      const result = await generateBrief(config, fixturesDir, {
        now: () => new Date('2026-12-10T23:30:00Z'),
        timeoutMs: 2000,
      });
      expect(result.hasUnavailable).toBe(false);
      expect(result.output.startsWith('Point du jour - vendredi 11 décembre 2026\n')).toBe(true);
      const calls = readFileSync(callLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(calls[0]).toEqual({
        mode: 'planning',
        name: 'my_schedule',
        arguments: { start: '2026-12-11', end: '2026-12-12' },
      });
    } finally {
      if (prevCallLog === undefined) delete process.env.CALL_LOG;
      else process.env.CALL_LOG = prevCallLog;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles FastMCP planning structuredContent, empty list, and ok=false payload', async () => {
    const structuredRes = await generateBrief(
      {
        version: 1,
        connectors: {
          planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning-structured'], env: [] },
        },
      },
      fixturesDir,
      { now: fixedClock, timeoutMs: 2000 },
    );
    expect(structuredRes.hasUnavailable).toBe(false);
    expect(structuredRes.output).toContain('- 10:00-10:30 [B-CPE-101] Soutenance CPool');

    const emptyRes = await generateBrief(
      {
        version: 1,
        connectors: {
          planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning-empty'], env: [] },
        },
      },
      fixturesDir,
      { now: fixedClock, timeoutMs: 2000 },
    );
    expect(emptyRes.hasUnavailable).toBe(false);
    expect(emptyRes.output).toContain("Planning : aucun événement aujourd'hui");

    const okFalseRes = await generateBrief(
      {
        version: 1,
        connectors: {
          planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning-ok-false'], env: [] },
        },
      },
      fixturesDir,
      { now: fixedClock, timeoutMs: 2000 },
    );
    expect(okFalseRes.hasUnavailable).toBe(true);
    expect(okFalseRes.output).toContain('Planning : indisponible : erreur du connecteur');
    expect(okFalseRes.output).not.toContain('SECRET_API_DETAIL');
  });

  it('reports non configure and indisponible in exact full output without blocking others', async () => {
    const config: Config = {
      version: 1,
      connectors: {
        planning: { domain: 'planning', command: 'node', args: [briefServer, 'error'], env: [] },
        crous: { domain: 'crous', command: 'node', args: [briefServer, 'crous'], env: [] },
      },
    };

    const result = await generateBrief(config, fixturesDir, {
      now: fixedClock,
      timeoutMs: 2000,
    });

    expect(result.hasUnavailable).toBe(true);
    expect(result.output).toBe(
      [
        'Point du jour - vendredi 11 décembre 2026',
        '',
        'Planning : indisponible : erreur du connecteur',
        '',
        'Moulinette : non configuré',
        '',
        'Crous :',
        '- Midi : Poulet basquaise, Riz / Pates pesto',
        '- Soir : Soupe de legumes',
        '',
        'Teams : non configuré',
      ].join('\n'),
    );
  });

  it('reports date change across midnight in Europe/Paris during collection', async () => {
    let ticks = 0;
    const midnightClock = () => {
      ticks += 1;
      // First read: 2026-12-10 23:59:59 Paris; subsequent reads: 2026-12-11 00:00:01 Paris.
      return ticks === 1 ? new Date('2026-12-10T22:59:59Z') : new Date('2026-12-10T23:00:01Z');
    };

    const result = await generateBrief(
      {
        version: 1,
        connectors: {
          planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning-empty'], env: [] },
          crous: { domain: 'crous', command: 'node', args: [briefServer, 'crous'], env: [] },
        },
      },
      fixturesDir,
      { now: midnightClock, timeoutMs: 2000 },
    );

    expect(result.hasUnavailable).toBe(true);
    expect(result.output).toContain('Planning : indisponible : date changée pendant la collecte');
    expect(result.output).toContain('Crous : indisponible : date changée pendant la collecte');
  });

  it('bounds huge Crous formulas list and preserves Teams section on CLI stdout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-huge-'));
    try {
      const configPath = join(dir, 'huge.json');
      writeFileSync(
        configPath,
        JSON.stringify({
          version: 1,
          connectors: {
            crous: { domain: 'crous', command: 'node', args: [briefServer, 'crous-huge'], env: [] },
            teams: { domain: 'teams', command: 'node', args: [briefServer, 'teams'], env: [] },
          },
        }),
      );
      const res = spawnSync(process.execPath, ['src/cli.ts', 'brief', '--config', configPath], {
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('+3990 autres');
      expect(res.stdout).toContain('Teams : 3 conversations non lues (2 MP, 1 canal)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never starts connector or calls tool when tool is classified write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-write-'));
    const callLog = join(dir, 'calls.jsonl');
    const startMarker = join(dir, 'started');
    const prevCallLog = process.env.CALL_LOG;
    const prevMarker = process.env.START_MARKER;
    process.env.CALL_LOG = callLog;
    process.env.START_MARKER = startMarker;
    try {
      const config: Config = {
        version: 1,
        connectors: {
          planning: {
            domain: 'planning',
            command: 'node',
            args: [briefServer, 'write-trap'],
            env: ['CALL_LOG', 'START_MARKER'],
          },
        },
      };

      const result = await generateBrief(config, fixturesDir, {
        now: fixedClock,
        timeoutMs: 2000,
        toolOverrides: { planning: 'register_event' },
      });

      expect(result.hasUnavailable).toBe(true);
      expect(result.output).toContain('Planning : indisponible : outil non autorisé');
      expect(existsSync(startMarker)).toBe(false);
      expect(existsSync(callLog)).toBe(false);
    } finally {
      if (prevCallLog === undefined) delete process.env.CALL_LOG;
      else process.env.CALL_LOG = prevCallLog;
      if (prevMarker === undefined) delete process.env.START_MARKER;
      else process.env.START_MARKER = prevMarker;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hides connector stderr and invalid config file content on CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-cli-'));
    try {
      const errConfig = join(dir, 'err.json');
      writeFileSync(
        errConfig,
        JSON.stringify({
          version: 1,
          connectors: {
            planning: { domain: 'planning', command: 'node', args: [briefServer, 'error'], env: [] },
          },
        }),
      );
      const errRes = spawnSync(process.execPath, ['src/cli.ts', 'brief', '--config', errConfig], {
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(errRes.status).toBe(1);
      expect(errRes.stdout).toContain('Planning : indisponible : erreur du connecteur');
      expect(errRes.stdout + errRes.stderr).not.toContain('FICTIVE-STDERR-SECRET-99');
      expect(errRes.stdout + errRes.stderr).not.toContain('RAW_SECRET_ERROR_DO_NOT_EXPOSE');

      const badJsonConfig = join(dir, 'bad.json');
      writeFileSync(badJsonConfig, 'FICTIVE-CONFIG-SECRET-TOKEN');
      for (const cmd of ['brief', 'doctor']) {
        const res = spawnSync(process.execPath, ['src/cli.ts', cmd, '--config', badJsonConfig], {
          encoding: 'utf8',
          timeout: 5000,
        });
        expect(res.status).toBe(1);
        expect(res.stderr).toContain('Configuration : erreur : JSON invalide');
        expect(res.stdout + res.stderr).not.toContain('FICTIVE-CONFIG-SECRET-TOKEN');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
