import type { Config, Connector } from './config.ts';
import { registry, type Domain } from './policy/registry.ts';
import { DEFAULT_TIMEOUT_MS, sanitize, withConnectorClient, type ConnectorOutcome } from './registry.ts';

const TIMEZONE = 'Europe/Paris';
const MAX_TEXT_LENGTH = 120;
const MAX_EVENTS = 20;
const MAX_MOULINETTE_ITEMS = 5;
const MAX_DISHES_PER_FORMULA = 8;

export interface BriefOptions {
  now?: () => Date;
  timeoutMs?: number;
  toolOverrides?: Partial<Record<Domain, string>>;
}

export interface BriefResult {
  output: string;
  hasUnavailable: boolean;
}

interface BriefContext {
  todayYmd: string;
  tomorrowYmd: string;
}

interface SectionSpec {
  domain: Domain;
  label: string;
  defaultTool: string;
  buildArgs: (ctx: BriefContext) => Record<string, unknown>;
  format: (data: unknown, ctx: BriefContext) => ConnectorOutcome<string>;
}

function cleanText(value: unknown, maxLength = MAX_TEXT_LENGTH): string {
  if (typeof value !== 'string') return '';
  const cleaned = sanitize(value).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function parisDateContext(date: Date): BriefContext {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const todayYmd = `${year}-${month}-${day}`;
  const tomorrow = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + 1));
  const tomorrowYmd = tomorrow.toISOString().slice(0, 10);
  return { todayYmd, tomorrowYmd };
}

function formatParisHeaderDate(date: Date): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: TIMEZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function formatTime(iso: unknown): string {
  if (typeof iso !== 'string') return '??:??';
  const match = iso.match(/T(\d{2}:\d{2})/);
  return match ? match[1]! : cleanText(iso, 16) || '??:??';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatPlanning(data: unknown): ConnectorOutcome<string> {
  if (!Array.isArray(data)) return { ok: false, error: 'réponse invalide' };
  if (data.length === 0) return { ok: true, value: "Planning : aucun événement aujourd'hui" };
  const lines = ['Planning :'];
  for (const item of data.slice(0, MAX_EVENTS)) {
    if (!isRecord(item)) return { ok: false, error: 'réponse invalide' };
    const start = formatTime(item.start);
    const end = formatTime(item.end);
    const moduleCode = isRecord(item.module) ? cleanText(item.module.code, 24) : '';
    const title = cleanText(item.title, MAX_TEXT_LENGTH) || 'Sans titre';
    const prefix = moduleCode ? `[${moduleCode}] ` : '';
    lines.push(`- ${start}-${end} ${prefix}${title}`);
  }
  return { ok: true, value: lines.join('\n') };
}

function formatMoulinette(data: unknown): ConnectorOutcome<string> {
  if (!Array.isArray(data)) return { ok: false, error: 'réponse invalide' };
  if (data.length === 0) return { ok: true, value: 'Moulinette : aucun résultat récent' };
  const lines = ['Moulinette :'];
  for (const item of data.slice(0, MAX_MOULINETTE_ITEMS)) {
    if (!isRecord(item) || !isRecord(item.tests)) return { ok: false, error: 'réponse invalide' };
    const project = cleanText(item.project, 60) || cleanText(item.slug, 60) || 'Projet';
    const unit = cleanText(item.unit, 24);
    const passed = typeof item.tests.passed === 'number' ? item.tests.passed : 0;
    const total = typeof item.tests.total === 'number' ? item.tests.total : 0;
    const pct = typeof item.tests.percent === 'number' ? ` (${item.tests.percent}%)` : '';
    const flags = Array.isArray(item.failure_flags)
      ? item.failure_flags.map(f => cleanText(f, 32)).filter(Boolean)
      : [];
    const unitPart = unit ? ` (${unit})` : '';
    const flagPart = flags.length > 0 ? ` [${flags.join(', ')}]` : '';
    lines.push(`- ${project}${unitPart} : ${passed}/${total}${pct}${flagPart}`);
  }
  return { ok: true, value: lines.join('\n') };
}

function formatFormulas(formulas: unknown): string {
  if (!Array.isArray(formulas) || formulas.length === 0) return '';
  const rendered: string[] = [];
  for (const formula of formulas) {
    if (!Array.isArray(formula)) continue;
    const dishes = formula
      .slice(0, MAX_DISHES_PER_FORMULA)
      .map(d => cleanText(d, 60))
      .filter(Boolean);
    if (dishes.length > 0) rendered.push(dishes.join(', '));
  }
  return rendered.join(' / ');
}

function formatCrous(data: unknown, ctx: BriefContext): ConnectorOutcome<string> {
  if (!isRecord(data)) return { ok: false, error: 'réponse invalide' };
  if (data.ok === false) return { ok: false, error: 'erreur du connecteur' };
  if (!Array.isArray(data.days)) return { ok: false, error: 'réponse invalide' };

  const todayEntry = data.days.find(d => isRecord(d) && d.date === ctx.todayYmd);
  if (!isRecord(todayEntry)) return { ok: true, value: "Crous : aucun menu pour aujourd'hui" };

  const midi = formatFormulas(todayEntry.midi);
  const soir = formatFormulas(todayEntry.soir);
  if (!midi && !soir) return { ok: true, value: "Crous : aucun menu pour aujourd'hui" };

  const lines = ['Crous :'];
  if (midi) lines.push(`- Midi : ${midi}`);
  if (soir) lines.push(`- Soir : ${soir}`);
  return { ok: true, value: lines.join('\n') };
}

function formatTeams(data: unknown): ConnectorOutcome<string> {
  if (!isRecord(data) || typeof data.unreadCount !== 'number') {
    return { ok: false, error: 'réponse invalide' };
  }
  const unread = data.unreadCount;
  if (unread === 0) return { ok: true, value: 'Teams : 0 message non lu' };
  const msgWord = unread === 1 ? 'message non lu' : 'messages non lus';
  const dmCount = typeof data.dmCount === 'number' ? data.dmCount : 0;
  const channelCount = typeof data.channelCount === 'number' ? data.channelCount : 0;
  const channelWord = channelCount === 1 ? 'canal' : 'canaux';
  return {
    ok: true,
    value: `Teams : ${unread} ${msgWord} (${dmCount} MP, ${channelCount} ${channelWord})`,
  };
}

const SECTIONS: readonly SectionSpec[] = [
  {
    domain: 'planning',
    label: 'Planning',
    defaultTool: 'my_schedule',
    buildArgs: ctx => ({ start: ctx.todayYmd, end: ctx.tomorrowYmd }),
    format: data => formatPlanning(data),
  },
  {
    domain: 'intranet',
    label: 'Moulinette',
    defaultTool: 'epitech_moulinette_results',
    buildArgs: () => ({ limit: MAX_MOULINETTE_ITEMS }),
    format: data => formatMoulinette(data),
  },
  {
    domain: 'crous',
    label: 'Crous',
    defaultTool: 'get_week_menu',
    buildArgs: () => ({ days: 1 }),
    format: (data, ctx) => formatCrous(data, ctx),
  },
  {
    domain: 'teams',
    label: 'Teams',
    defaultTool: 'teams_epitech_unread',
    buildArgs: () => ({}),
    format: data => formatTeams(data),
  },
];

async function callReadTool(
  domain: Domain,
  toolName: string,
  args: Record<string, unknown>,
  connector: Connector,
  configDir: string,
  timeoutMs: number,
): Promise<ConnectorOutcome<unknown>> {
  // Enforce read-only policy before launching or calling any connector tool.
  if (registry[`${domain}/${toolName}`] !== 'read') {
    return { ok: false, error: 'outil non autorisé' };
  }

  return withConnectorClient(connector, configDir, timeoutMs, async (client) => {
    const res = await client.callTool({ name: toolName, arguments: args });
    if (res.isError) return { ok: false, error: 'erreur du connecteur' };

    const content = Array.isArray(res.content) ? res.content : [];
    const textItem = content.find(
      (item): item is { type: 'text'; text: string } =>
        isRecord(item) && item.type === 'text' && typeof item.text === 'string',
    );
    if (!textItem) return { ok: false, error: 'réponse invalide' };

    try {
      return { ok: true, value: JSON.parse(textItem.text) };
    } catch {
      return { ok: false, error: 'réponse invalide' };
    }
  });
}

function findConnector(config: Config, domain: Domain): Connector | undefined {
  for (const connector of Object.values(config.connectors)) {
    if (connector.domain === domain) return connector;
  }
  return undefined;
}

/** Assemble the daily briefing locally without calling any language model. */
export async function generateBrief(
  config: Config,
  configDir: string,
  options: BriefOptions = {},
): Promise<BriefResult> {
  const now = (options.now ?? (() => new Date()))();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ctx = parisDateContext(now);
  const header = `Point du jour - ${formatParisHeaderDate(now)}`;

  const outcomes = await Promise.allSettled(
    SECTIONS.map(async (section): Promise<{ text: string; unavailable: boolean }> => {
      const connector = findConnector(config, section.domain);
      if (!connector) {
        return { text: `${section.label} : non configuré`, unavailable: false };
      }

      const toolName = options.toolOverrides?.[section.domain] ?? section.defaultTool;
      const rawOutcome = await callReadTool(
        section.domain,
        toolName,
        section.buildArgs(ctx),
        connector,
        configDir,
        timeoutMs,
      );
      if (!rawOutcome.ok) {
        return { text: `${section.label} : indisponible : ${rawOutcome.error}`, unavailable: true };
      }

      const formatted = section.format(rawOutcome.value, ctx);
      if (!formatted.ok) {
        return { text: `${section.label} : indisponible : ${formatted.error}`, unavailable: true };
      }

      return { text: formatted.value, unavailable: false };
    }),
  );

  let hasUnavailable = false;
  const blocks = outcomes.map((outcome, index) => {
    if (outcome.status === 'fulfilled') {
      if (outcome.value.unavailable) hasUnavailable = true;
      return outcome.value.text;
    }
    hasUnavailable = true;
    return `${SECTIONS[index]!.label} : indisponible : échec au démarrage`;
  });

  return {
    output: [header, ...blocks].join('\n\n'),
    hasUnavailable,
  };
}
