import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateBrief } from '../src/brief.ts';
import type { Config } from '../src/config.ts';

const fixturesDir = resolve('test/fixtures');
const briefServer = resolve('test/fixtures/brief-server.mjs');
const fixedClock = () => new Date('2026-12-11T07:30:00Z');

describe('brief', () => {
  it('renders all four sections with fixed clock and sanitizes connector text', async () => {
    const config: Config = {
      version: 1,
      connectors: {
        planning: { domain: 'planning', command: 'node', args: [briefServer, 'planning'], env: [] },
        intranet: { domain: 'intranet', command: 'node', args: [briefServer, 'intranet'], env: [] },
        crous: { domain: 'crous', command: 'node', args: [briefServer, 'crous'], env: [] },
        teams: { domain: 'teams', command: 'node', args: [briefServer, 'teams'], env: [] },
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
        'Teams : 3 messages non lus (2 MP, 1 canal)',
      ].join('\n'),
    );
    expect(result.output).not.toContain('\u001b');
  });

  it('reports non configure and indisponible without blocking other sections', async () => {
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
    expect(result.output).toContain('Planning : indisponible : erreur du connecteur');
    expect(result.output).not.toContain('RAW_SECRET_ERROR_DO_NOT_EXPOSE');
    expect(result.output).toContain('Moulinette : non configuré');
    expect(result.output).toContain('Crous :\n- Midi : Poulet basquaise, Riz / Pates pesto');
    expect(result.output).toContain('Teams : non configuré');
  });

  it('exits 0 when sections are only unconfigured or succeeding', async () => {
    const config: Config = {
      version: 1,
      connectors: {
        teams: { domain: 'teams', command: 'node', args: [briefServer, 'teams'], env: [] },
      },
    };

    const result = await generateBrief(config, fixturesDir, {
      now: fixedClock,
      timeoutMs: 2000,
    });

    expect(result.hasUnavailable).toBe(false);
    expect(result.output).toContain('Planning : non configuré');
    expect(result.output).toContain('Teams : 3 messages non lus (2 MP, 1 canal)');
  });

  it('never calls a tool classified as write in the policy registry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-write-'));
    const callLog = join(dir, 'calls.jsonl');
    const prevCallLog = process.env.CALL_LOG;
    process.env.CALL_LOG = callLog;
    try {
      const config: Config = {
        version: 1,
        connectors: {
          planning: {
            domain: 'planning',
            command: 'node',
            args: [briefServer, 'write-trap'],
            env: ['CALL_LOG'],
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
      const logged = (() => {
        try {
          return readFileSync(callLog, 'utf8').trim();
        } catch {
          return '';
        }
      })();
      expect(logged).toBe('');
    } finally {
      if (prevCallLog === undefined) delete process.env.CALL_LOG;
      else process.env.CALL_LOG = prevCallLog;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs via CLI and returns exit code 0 or 1 appropriately', () => {
    const dir = mkdtempSync(join(tmpdir(), 'epihub-brief-cli-'));
    try {
      const okConfig = join(dir, 'ok.json');
      writeFileSync(
        okConfig,
        JSON.stringify({
          version: 1,
          connectors: {
            teams: { domain: 'teams', command: 'node', args: [briefServer, 'teams'], env: [] },
          },
        }),
      );
      const okRes = spawnSync(process.execPath, ['src/cli.ts', 'brief', '--config', okConfig], {
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(okRes.status).toBe(0);
      expect(okRes.stdout).toContain('Point du jour - ');
      expect(okRes.stdout).toContain('Teams : 3 messages non lus (2 MP, 1 canal)');

      const failConfig = join(dir, 'fail.json');
      writeFileSync(
        failConfig,
        JSON.stringify({
          version: 1,
          connectors: {
            planning: { domain: 'planning', command: 'node', args: [briefServer, 'malformed'], env: [] },
          },
        }),
      );
      const failRes = spawnSync(process.execPath, ['src/cli.ts', 'brief', '--config', failConfig], {
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(failRes.status).toBe(1);
      expect(failRes.stdout).toContain('Planning : indisponible : réponse invalide');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
