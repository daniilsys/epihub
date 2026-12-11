import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const mode = process.argv[2] ?? 'planning';
const callLog = process.env.CALL_LOG;

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function textResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;

  if (request.method === 'initialize') {
    reply(request.id, {
      protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: `fake-${mode}`, version: '1.0.0' },
    });
    continue;
  }

  if (request.method === 'tools/list') {
    reply(request.id, { tools: [] });
    continue;
  }

  if (request.method === 'tools/call') {
    if (callLog) {
      appendFileSync(callLog, JSON.stringify(request.params) + '\n');
    }

    const name = request.params?.name;
    const args = request.params?.arguments ?? {};

    if (mode === 'planning' && name === 'my_schedule') {
      reply(
        request.id,
        textResult([
          {
            id: 101,
            title: '\u001b[31mKick-off MyHunter\u001b[0m',
            module: { unit_instance_id: 1, code: 'G-MUL-100', name: 'MyHunter' },
            start: `${args.start}T09:00+01:00`,
            end: `${args.start}T11:00+01:00`,
            registered: true,
          },
          {
            id: 102,
            title: 'Follow-up Organized',
            module: { unit_instance_id: 2, code: 'B-CPE-100', name: 'Organized' },
            start: `${args.start}T14:00+01:00`,
            end: `${args.start}T15:30+01:00`,
            registered: true,
          },
        ]),
      );
      continue;
    }

    if (mode === 'intranet' && name === 'epitech_moulinette_results') {
      reply(
        request.id,
        textResult([
          {
            run_id: 501,
            project: 'MyHunter',
            unit: 'G-MUL-100',
            tests: { passed: 18, total: 20, percent: 90, crashed: 0, mandatory_failed: 0 },
            failure_flags: [],
          },
          {
            run_id: 500,
            project: 'Organized',
            unit: 'B-CPE-100',
            tests: { passed: 12, total: 12, percent: 100, crashed: 0, mandatory_failed: 0 },
            failure_flags: [],
          },
        ]),
      );
      continue;
    }

    if (mode === 'crous' && name === 'get_week_menu') {
      reply(
        request.id,
        textResult({
          ok: true,
          days: [
            {
              date: '2026-12-11',
              midi: [
                ['Poulet basquaise', 'Riz'],
                ['Pates pesto'],
              ],
              soir: [['Soupe de legumes']],
            },
          ],
        }),
      );
      continue;
    }

    if (mode === 'teams' && name === 'teams_epitech_unread') {
      reply(
        request.id,
        textResult({
          generatedAt: '2026-12-11T08:00:00Z',
          unreadCount: 3,
          dmCount: 2,
          channelCount: 1,
          unread: [],
        }),
      );
      continue;
    }

    if (mode === 'error') {
      reply(request.id, {
        isError: true,
        content: [{ type: 'text', text: 'RAW_SECRET_ERROR_DO_NOT_EXPOSE' }],
      });
      continue;
    }

    if (mode === 'malformed') {
      reply(request.id, {
        content: [{ type: 'text', text: '{not-valid-json' }],
      });
      continue;
    }

    if (mode === 'write-trap') {
      reply(request.id, textResult({ ok: true }));
      continue;
    }

    reply(request.id, { isError: true, content: [{ type: 'text', text: 'unexpected tool' }] });
  }
}
