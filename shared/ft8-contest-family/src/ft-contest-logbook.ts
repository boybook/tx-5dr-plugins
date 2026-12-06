import type {
  PluginPanelDescriptor,
  PluginUIPageDescriptor,
  QSORecord,
} from '@tx5dr/contracts';
import type {
  PluginHooks,
  StrategyMessagePresentationProjection,
  StrategyPluginContext,
  StrategyQSOCompletionEffect,
} from '@tx5dr/plugin-api';
import {
  CONTEST_WORKBENCH_ACTIONS,
  createContestQsoEnvelopeAdapter,
  DEFAULT_CONTEST_LOGBOOK_ENTRY,
  DEFAULT_CONTEST_LOGBOOK_PAGE_ID,
  DEFAULT_CONTEST_LOGBOOK_PANEL_ID,
  defaultContestSession,
  defaultContestWorkbench,
  formatFT8ContestSubmission,
  maidenheadDistanceKm,
  officialContestExporter,
  parseContestAdifContent,
  projectFT8ContestQsos,
  scoreFT8ContestQsos,
  type ContestLogbookExporter,
  type ContestLogbookModule,
  type ContestLogbookPermissions,
  type ContestLogbookQsoRow,
  type ContestLogbookViewModel,
  type ContestModuleCleanup,
  type ContestSessionContext,
  type ContestSessionModule,
  type ContestWorkbenchRequest,
  type FT8ContestDefinition,
  type FT8ContestQso,
  type StandardContestLogbookSession,
} from '@tx5dr/plugin-api/contest';
import type { ContestOperatingTimeRule } from './ft-contests.js';

const BAND_RANGES_HZ: ReadonlyArray<readonly [band: string, minHz: number, maxHz: number]> = [
  ['160M', 1_800_000, 2_000_000],
  ['80M', 3_500_000, 4_000_000],
  ['60M', 5_000_000, 5_500_000],
  ['40M', 7_000_000, 7_300_000],
  ['30M', 10_100_000, 10_150_000],
  ['20M', 14_000_000, 14_350_000],
  ['17M', 18_068_000, 18_168_000],
  ['15M', 21_000_000, 21_450_000],
  ['12M', 24_890_000, 24_990_000],
  ['10M', 28_000_000, 29_700_000],
  ['6M', 50_000_000, 54_000_000],
  ['2M', 144_000_000, 148_000_000],
  ['70CM', 420_000_000, 450_000_000],
  ['23CM', 1_240_000_000, 1_300_000_000],
];

function resolveBandFromFrequency(frequencyHz: number): string | undefined {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) return undefined;
  for (const [band, minHz, maxHz] of BAND_RANGES_HZ) {
    if (frequencyHz >= minHz && frequencyHz <= maxHz) return band;
  }
  return undefined;
}

function modeOf(record: QSORecord): 'FT8' | 'FT4' | undefined {
  const mode = record.mode.trim().toUpperCase();
  const submode = record.submode?.trim().toUpperCase();
  if (mode === 'FT8' || submode === 'FT8') return 'FT8';
  if (mode === 'FT4' || submode === 'FT4') return 'FT4';
  return undefined;
}

function adifField(name: string, value: string): string {
  return `<${name}:${value.length}>${value}`;
}

function formatADIFDate(value: number): string {
  const date = new Date(value);
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`;
}

function formatADIFTime(value: number): string {
  const date = new Date(value);
  return `${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}${String(date.getUTCSeconds()).padStart(2, '0')}`;
}

export function generateContestAdifFile(records: readonly QSORecord[]): string {
  const lines = [
    '<adif_ver:3>3.1',
    adifField('programid', 'TX5DR-CONTEST-LOGBOOK'),
    '<eoh>',
  ];
  for (const qso of records) {
    const fields: string[] = [];
    const callsign = qso.callsign.trim().toUpperCase();
    if (callsign) fields.push(adifField('call', callsign));
    fields.push(adifField('qso_date', formatADIFDate(qso.startTime)));
    fields.push(adifField('time_on', formatADIFTime(qso.startTime)));
    if (typeof qso.endTime === 'number' && Number.isFinite(qso.endTime)) {
      fields.push(adifField('qso_date_off', formatADIFDate(qso.endTime)));
      fields.push(adifField('time_off', formatADIFTime(qso.endTime)));
    }
    fields.push(adifField('freq', (qso.frequency / 1_000_000).toFixed(6)));
    const band = resolveBandFromFrequency(qso.frequency);
    if (band) fields.push(adifField('band', band));
    const mode = qso.mode.trim().toUpperCase();
    if (mode) fields.push(adifField('mode', mode));
    if (qso.submode) fields.push(adifField('submode', qso.submode.trim().toUpperCase()));
    if (qso.grid) fields.push(adifField('gridsquare', qso.grid.trim().toUpperCase().slice(0, 4)));
    if (qso.contestId) fields.push(adifField('contest_id', qso.contestId));
    if (qso.contestEntry) fields.push(adifField('app_tx5dr_contest_entry', JSON.stringify(qso.contestEntry)));
    if (qso.myCallsign) fields.push(adifField('station_callsign', qso.myCallsign.trim().toUpperCase()));
    if (qso.myGrid) fields.push(adifField('my_gridsquare', qso.myGrid.trim().toUpperCase().slice(0, 4)));
    if (qso.reportSent) fields.push(adifField('rst_sent', qso.reportSent));
    if (qso.reportReceived) fields.push(adifField('rst_rcvd', qso.reportReceived));
    if (qso.comment) fields.push(adifField('comment', qso.comment));
    lines.push(`${fields.join('')}<eor>`);
  }
  return `${lines.join('\r\n')}\r\n`;
}

function extractNumericReport(report: string | undefined): string | undefined {
  if (!report) return undefined;
  const trimmed = report.trim().replace(/^R(?=[+-]?\d)/i, '');
  if (!/^[+-]?\d{1,3}$/.test(trimmed)) return undefined;
  return trimmed;
}

function defaultExchangeFields(
  grid: string | undefined,
  report: string | undefined,
): Record<string, string> {
  const fields: Record<string, string> = {};
  const normalizedGrid = grid?.trim().toUpperCase().slice(0, 4);
  if (normalizedGrid) fields.grid = normalizedGrid;
  const normalizedReport = extractNumericReport(report);
  if (normalizedReport) {
    fields.snr = normalizedReport;
    fields.report = normalizedReport;
  }
  return fields;
}

function mergeExchangeFields(
  persisted: Readonly<Record<string, string>> | undefined,
  fallback: Record<string, string>,
): Record<string, string> {
  if (!persisted) return fallback;
  const merged: Record<string, string> = { ...fallback };
  for (const [key, value] of Object.entries(persisted)) {
    if (typeof value === 'string' && value.trim() !== '') {
      merged[key] = value;
    }
  }
  return merged;
}

function formatDurationMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

function evaluateOperatingTimeLimit<TQso extends FT8ContestQso<unknown>>(
  ordered: readonly { qso: TQso; baseEligible: boolean; status: string }[],
  rule: ContestOperatingTimeRule,
): {
  overLimitIndices: Set<number>;
  activeMinutes: number;
  offTimeMinutes: number;
  offTimePeriods: number;
} {
  const activeIndices: number[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const entry = ordered[i]!;
    if (entry.baseEligible && entry.status !== 'excluded') {
      activeIndices.push(i);
    }
  }
  const minOffTimeMs = rule.minOffTimeMinutes * 60_000;
  const maxOperatingMs = rule.maxOperatingMinutes * 60_000;
  const candidateBreaks: Array<{ gapIndex: number; durationMs: number }> = [];
  for (let k = 1; k < activeIndices.length; k += 1) {
    const prev = ordered[activeIndices[k - 1]!]!.qso.startTime;
    const next = ordered[activeIndices[k]!]!.qso.startTime;
    const durationMs = Math.max(0, next - prev);
    if (durationMs >= minOffTimeMs) {
      candidateBreaks.push({ gapIndex: k, durationMs });
    }
  }
  const selectedBreaks = rule.maxOffTimePeriods !== undefined
    ? [...candidateBreaks]
        .sort((left, right) => right.durationMs - left.durationMs || left.gapIndex - right.gapIndex)
        .slice(0, rule.maxOffTimePeriods)
    : candidateBreaks;
  const offTimeGapSet = new Set(selectedBreaks.map((item) => item.gapIndex));

  const overLimitIndices = new Set<number>();
  let cumulativeActiveMs = 0;
  let offTimeMs = 0;
  for (let k = 1; k < activeIndices.length; k += 1) {
    const prev = ordered[activeIndices[k - 1]!]!.qso.startTime;
    const next = ordered[activeIndices[k]!]!.qso.startTime;
    const deltaMs = Math.max(0, next - prev);
    if (offTimeGapSet.has(k)) {
      offTimeMs += deltaMs;
    } else {
      cumulativeActiveMs += deltaMs;
    }
    if (cumulativeActiveMs > maxOperatingMs) {
      overLimitIndices.add(activeIndices[k]!);
    }
  }
  return {
    overLimitIndices,
    activeMinutes: Math.round(cumulativeActiveMs / 60_000),
    offTimeMinutes: Math.round(offTimeMs / 60_000),
    offTimePeriods: offTimeGapSet.size,
  };
}

function projectRecordToContestQso<TExchange, TQso extends FT8ContestQso<TExchange>>(
  contest: FT8ContestDefinition<TExchange, TQso, void>,
  record: QSORecord,
): TQso | null {
  const band = resolveBandFromFrequency(record.frequency);
  const mode = modeOf(record);
  if (!band || !mode) return null;
  const entry = record.contestEntry;
  const sentFields = mergeExchangeFields(
    entry?.sent as Readonly<Record<string, string>> | undefined,
    defaultExchangeFields(record.myGrid, record.reportSent),
  );
  const receivedFields = mergeExchangeFields(
    entry?.received as Readonly<Record<string, string>> | undefined,
    defaultExchangeFields(record.grid, record.reportReceived),
  );
  // Note: avoid passing empty string for `grid` so `missingGrid: 'ZZ00'` fallback activates on plugin-api 2.6.0.
  const sent = contest.exchange.decode(sentFields);
  const received = contest.exchange.decode(receivedFields);
  const operatorGrid = record.myGrid?.trim().toUpperCase().slice(0, 4);
  const receivedGrid = typeof receivedFields.grid === 'string'
    ? receivedFields.grid.trim().toUpperCase().slice(0, 4)
    : undefined;
  const explicitStatus = entry?.annotations?.status;
  const status = explicitStatus === 'excluded'
    ? 'excluded'
    : explicitStatus === 'x-qso'
      ? 'x-qso'
      : explicitStatus === 'included'
        ? 'included'
        : explicitStatus === 'review' || !sent.ok || !received.ok
          ? 'review'
          : 'included';
  return {
    qsoId: record.id,
    callsign: record.callsign.trim().toUpperCase(),
    band,
    mode,
    startTime: record.startTime,
    status,
    sentExchange: sent.ok ? sent.value : undefined,
    receivedExchange: received.ok ? received.value : undefined,
    operatorCallsign: record.myCallsign?.trim().toUpperCase() ?? '',
    operatorGrid,
    frequencyKhz: Number.isFinite(record.frequency) && record.frequency > 0
      ? Math.round(record.frequency / 1000)
      : undefined,
    distanceKm: operatorGrid && receivedGrid
      ? maidenheadDistanceKm(operatorGrid, receivedGrid)
      : undefined,
  } as unknown as TQso;
}

function gridField(exchange: unknown): string | undefined {
  if (!exchange || typeof exchange !== 'object') return undefined;
  const value = (exchange as { grid?: unknown }).grid;
  if (typeof value !== 'string') return undefined;
  const field = value.trim().toUpperCase().slice(0, 2);
  return /^[A-R]{2}$/.test(field) ? field : undefined;
}

function buildMessagePresentation<TExchange, TQso extends FT8ContestQso<TExchange>>(
  contest: FT8ContestDefinition<TExchange, TQso, void>,
  records: readonly QSORecord[],
  revision: number,
): StrategyMessagePresentationProjection {
  const workedByBand = new Map<string, Set<string>>();
  const workedFieldsByBand = new Map<string, Set<string>>();
  for (const record of records) {
    const qso = projectRecordToContestQso(contest, record);
    if (!qso || qso.status === 'x-qso' || qso.status === 'excluded') continue;
    const callsign = qso.callsign.trim().toUpperCase();
    const band = qso.band.trim().toUpperCase();
    if (!callsign || !band) continue;
    const worked = workedByBand.get(band) ?? new Set<string>();
    worked.add(callsign);
    workedByBand.set(band, worked);
    const field = gridField(qso.receivedExchange);
    if (field) {
      const fields = workedFieldsByBand.get(band) ?? new Set<string>();
      fields.add(field);
      workedFieldsByBand.set(band, fields);
    }
  }
  const asRecord = (values: Map<string, Set<string>>): Record<string, string[]> => Object.fromEntries(
    [...values].map(([key, entries]) => [key, [...entries].sort()]),
  );
  const bandAssignments = [...workedByBand].flatMap(([band, callsigns]) => [...callsigns].map((subject) => ({
    subject,
    partition: band,
    classId: 'contest-worked',
  })));
  return {
    revision,
    mode: 'replace-logbook',
    subject: 'sender-callsign',
    partitionBy: 'band',
    eligiblePartitions: contest.bands.map((band) => band.toUpperCase()),
    defaultClass: 'contest-new-call',
    classes: {
      'contest-new-field': {
        badges: [{ label: 'contestNewMultiplier', tone: 'secondary' }],
        row: { tone: 'secondary', background: 'soft', accent: true },
        emphasisWhen: [{ firstTokenIn: ['CQ'] }, { anyTokenIn: ['RR73', 'RRR', '73'] }],
      },
      'contest-new-call': {
        badges: [{ label: 'contestNewCallsign', tone: 'warning' }],
        row: { tone: 'warning', background: 'soft', accent: true },
        emphasisWhen: [{ firstTokenIn: ['CQ'] }, { anyTokenIn: ['RR73', 'RRR', '73'] }],
      },
      'contest-worked': { textDecoration: 'line-through', opacity: 'muted' },
    },
    assignments: bandAssignments,
    noveltyRules: [{
      fact: 'grid-field-2',
      knownValuesByPartition: asRecord(workedFieldsByBand),
      classId: 'contest-new-field',
    }],
  };
}

function createImportToken(): string {
  return `contest-import-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function decodeAction(action: string, data: unknown): ContestWorkbenchRequest {
  const payload = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  if (action === CONTEST_WORKBENCH_ACTIONS.saveSettings) return { action, payload };
  if (action === CONTEST_WORKBENCH_ACTIONS.setQsoStatus) {
    if (typeof payload.qsoId !== 'string' || !['included', 'review', 'excluded', 'x-qso'].includes(String(payload.status))) {
      throw new Error('contest_logbook_invalid_qso_status_request');
    }
    return { action, payload: { qsoId: payload.qsoId, status: payload.status } };
  }
  if (action === CONTEST_WORKBENCH_ACTIONS.previewImport) {
    if (typeof payload.path !== 'string' || !payload.path.startsWith('imports/')) throw new Error('contest_logbook_invalid_import_path');
    return { action, payload: { path: payload.path, fileName: typeof payload.fileName === 'string' ? payload.fileName : 'log.adi' } };
  }
  if (action === CONTEST_WORKBENCH_ACTIONS.commitImport || action === 'cancel-import') {
    if (typeof payload.token !== 'string' || !payload.token) throw new Error('contest_logbook_import_token_required');
    return { action, payload: { token: payload.token } };
  }
  if (action === CONTEST_WORKBENCH_ACTIONS.export) {
    if (typeof payload.formatId !== 'string' || !payload.formatId) throw new Error('contest_logbook_export_format_required');
    return { action, payload: { formatId: payload.formatId } };
  }
  throw new Error(`contest_logbook_unknown_action:${action}`);
}

function formatExchangeDisplay(exchange: unknown): string | undefined {
  if (!exchange || typeof exchange !== 'object') return undefined;
  const record = exchange as Record<string, unknown>;
  if (typeof record.snr === 'number' && typeof record.grid === 'string') {
    const sign = record.snr < 0 ? '-' : '+';
    const mag = String(Math.abs(Math.trunc(record.snr))).padStart(2, '0');
    return `${sign}${mag} ${record.grid}`;
  }
  if (typeof record.report === 'string' && typeof record.value === 'string') {
    return `${record.report} ${record.value}`;
  }
  if (typeof record.grid === 'string') {
    return record.grid;
  }
  return JSON.stringify(exchange);
}

/**
 * Self-contained FT8/FT4 contest logbook module compatible with @tx5dr/plugin-api ^2.6.0.
 * Fixes:
 * - ADIF export including remote `<call>` and valid header without stray `<EOR>`
 * - Automatic extraction of grid + SNR reports and `ZZ00` missing-grid fallback
 * - Operator status updates (`set-qso-status`) persisted even on records without prior `contestEntry`
 * - Official 24-hour operating-time and off-time scoring rules
 * - Race-free deferred session startup/teardown without `contest_session_already_open` or unhandled rejections
 */
export function createFTContestLogbook<
  TExchange,
  TQso extends FT8ContestQso<TExchange>,
>(options: {
  readonly contest: FT8ContestDefinition<TExchange, TQso, void>;
  readonly operatingTimeLimit?: ContestOperatingTimeRule;
}): ContestLogbookModule<
  FT8ContestDefinition<TExchange, TQso, void>,
  StandardContestLogbookSession,
  ContestLogbookPermissions
> {
  const { contest, operatingTimeLimit } = options;
  const pageId = DEFAULT_CONTEST_LOGBOOK_PAGE_ID;
  const envelope = createContestQsoEnvelopeAdapter(contest);
  const messagePresentations = new Map<string, StrategyMessagePresentationProjection>();
  const presentationRevisions = new Map<string, number>();
  const sessionReady = new Map<string, Promise<void>>();
  const sessionCleanups = new Map<string, ContestModuleCleanup | undefined>();
  const pendingImports = new Map<string, {
    operatorId: string;
    pageSessionId: string;
    records: QSORecord[];
    createdAt: number;
  }>();

  const sessionBase = defaultContestSession<
    FT8ContestDefinition<TExchange, TQso, void>,
    StandardContestLogbookSession
  >({
    create: () => ({ schemaVersion: 1, revision: 0, settings: {} }),
  });

  const refreshMessagePresentation = async (
    operatorId: string,
    context: ContestSessionContext,
    records?: readonly QSORecord[],
  ): Promise<void> => {
    try {
      const snapshotRecords = records ?? (await sessionBase.access(context).snapshot()).records;
      const revision = (presentationRevisions.get(operatorId) ?? 0) + 1;
      presentationRevisions.set(operatorId, revision);
      const projection = buildMessagePresentation(contest, snapshotRecords, revision);
      messagePresentations.set(operatorId, projection);
    } catch (error) {
      context.log.debug('Contest message presentation refresh failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const session: ContestSessionModule<
    FT8ContestDefinition<TExchange, TQso, void>,
    ContestLogbookPermissions
  > = {
    id: sessionBase.id,
    async setup(input) {
      const operatorId = input.context.operator.id;
      let disposed = false;
      let initPromise: Promise<void> | undefined;
      let resolveReady!: () => void;
      let rejectReady!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });
      void ready.catch(() => undefined);
      sessionReady.set(operatorId, ready);

      const initialize = async (signal?: AbortSignal): Promise<void> => {
        if (disposed || signal?.aborted) {
          resolveReady();
          return;
        }
        const run = (async () => {
          try {
            const cleanup = await sessionBase.setup({ ...input, contest });
            if (disposed || signal?.aborted) {
              await cleanup?.(input.context);
              resolveReady();
              return;
            }
            sessionCleanups.set(operatorId, cleanup ?? undefined);
            await refreshMessagePresentation(operatorId, input.context as ContestSessionContext);
            resolveReady();
          } catch (error) {
            rejectReady(error);
            throw error;
          }
        })();
        initPromise = run;
        return run;
      };

      let cancelDeferred: (() => void) | undefined;
      if (input.context.lifecycle) {
        cancelDeferred = input.context.lifecycle.scheduleAfterStartup(
          `contest-logbook:${operatorId}`,
          (signal) => initialize(signal),
        );
      } else {
        await initialize();
      }

      return async (context) => {
        disposed = true;
        try {
          cancelDeferred?.();
          if (initPromise) {
            await initPromise.catch(() => undefined);
          } else {
            resolveReady();
          }
          await sessionCleanups.get(context.operator.id)?.(context);
        } finally {
          sessionCleanups.delete(context.operator.id);
          if (sessionReady.get(context.operator.id) === ready) {
            sessionReady.delete(context.operator.id);
          }
          messagePresentations.delete(context.operator.id);
        }
      };
    },
  };

  const columns = [
    { key: 'callsign', label: 'Callsign' },
    { key: 'band', label: 'Band' },
    { key: 'mode', label: 'Mode' },
    { key: 'time', label: 'Time' },
    { key: 'receivedExchange', label: 'Exchange' },
  ] as const;

  const adifExporter: ContestLogbookExporter<QSORecord, void> = {
    id: 'adif',
    label: 'ADIF',
    extension: '.adi',
    mediaType: 'text/plain',
    format(records) {
      return generateContestAdifFile(records);
    },
  };

  const cabrilloExporter = officialContestExporter(contest, undefined);
  const exporters: ContestLogbookExporter<unknown, unknown>[] = [
    adifExporter as unknown as ContestLogbookExporter<unknown, unknown>,
    cabrilloExporter as unknown as ContestLogbookExporter<unknown, unknown>,
  ];

  const workbench = defaultContestWorkbench<
    FT8ContestDefinition<TExchange, TQso, void>,
    ContestLogbookViewModel,
    ContestWorkbenchRequest,
    unknown,
    ContestLogbookPermissions
  >({
    pageId,
    getState: async ({ context }) => {
      const operatorId = context.operator.id;
      await sessionReady.get(operatorId);
      const sessionState = sessionBase.forOperator(operatorId).read();
      const snapshot = await sessionBase.access(context as ContestSessionContext).snapshot();
      await refreshMessagePresentation(operatorId, context as ContestSessionContext, snapshot.records);
      const projectedEntries = snapshot.records.flatMap((record) => {
        const qso = projectRecordToContestQso(contest, record);
        return qso ? [{ record, qso }] : [];
      });
      const projection = projectFT8ContestQsos(contest, projectedEntries.map(({ qso }) => qso));

      const start = Date.parse(contest.edition.startAt);
      const end = Date.parse(contest.edition.endAt);
      const modes = new Set(contest.modes);
      const bands = new Set(contest.bands.map((band) => band.toUpperCase()));
      const operatingEval = operatingTimeLimit
        ? evaluateOperatingTimeLimit(
            projection.map((item) => {
              const band = item.qso.band.trim().toUpperCase();
              const baseEligible = Number.isFinite(item.qso.startTime)
                && item.qso.startTime >= start
                && item.qso.startTime < end
                && modes.has(item.qso.mode)
                && bands.has(band);
              return { qso: item.qso, baseEligible, status: item.qso.status ?? 'included' };
            }),
            operatingTimeLimit,
          )
        : undefined;

      const recordsById = new Map(projectedEntries.map((entry) => [
        (entry.qso as TQso & { qsoId?: string }).qsoId,
        entry.record,
      ]));

      const adjustedProjection = projection.map((item, index) => {
        const overLimit = operatingEval?.overLimitIndices.has(index) ?? false;
        const issues = overLimit
          ? [...item.issues, 'over_operating_limit']
          : [...item.issues];
        const scoreEligible = item.scoreEligible && !overLimit;
        return {
          ...item,
          issues,
          scoreEligible,
          eligible: scoreEligible,
        };
      });

      const rows: ContestLogbookQsoRow[] = adjustedProjection.map((item) => {
        const qso = item.qso as TQso & {
          qsoId?: string;
          operatorCallsign?: string;
          operatorGrid?: string;
        };
        const sourceRecord = recordsById.get(qso.qsoId) ?? projectedEntries[0]!.record;
        return {
          id: sourceRecord.id,
          callsign: qso.callsign,
          band: qso.band,
          mode: qso.mode,
          time: qso.startTime,
          status: qso.status === 'review'
            ? 'review'
            : qso.status === 'excluded'
              ? 'excluded'
              : qso.status === 'x-qso'
                ? 'x-qso'
                : 'included',
          sentExchange: formatExchangeDisplay(qso.sentExchange),
          receivedExchange: formatExchangeDisplay(qso.receivedExchange),
          operatorCallsign: qso.operatorCallsign,
          operatorGrid: qso.operatorGrid,
          distanceKm: qso.distanceKm,
          fields: {
            eligible: item.scoreEligible,
            submissionEligible: item.submissionEligible,
            dupe: item.dupe,
            issues: item.issues,
          },
        };
      });

      const score = operatingTimeLimit
        ? contest.scoring.aggregate(
            adjustedProjection
              .filter((row) => row.scoreEligible)
              .map((row) => contest.scoring.score(row.qso)),
          )
        : scoreFT8ContestQsos(contest, projectedEntries.map(({ qso }) => qso));

      const issues = adjustedProjection.flatMap((item) => {
        const qsoId = (item.qso as TQso & { qsoId?: string }).qsoId;
        return item.issues.map((code) => ({
          code,
          message: code === 'over_operating_limit'
            ? `Past ${Math.round((operatingTimeLimit?.maxOperatingMinutes ?? 1440) / 60)}h scoring time (kept in submitted log, not scored)`
            : code,
          qsoId,
          severity: code === 'review' || code === 'dupe' || code === 'over_operating_limit'
            ? 'warning' as const
            : 'info' as const,
        }));
      });

      const hostHealth = sessionBase.getHealth(operatorId);
      const operatingSummaryText = operatingTimeLimit && operatingEval
        ? ` Operating time: ${formatDurationMinutes(operatingEval.activeMinutes)} / ${formatDurationMinutes(operatingTimeLimit.maxOperatingMinutes)} (off-time >= ${operatingTimeLimit.minOffTimeMinutes}m, breaks: ${operatingEval.offTimePeriods}).`
        : '';

      return {
        schemaVersion: 1,
        contest: {
          id: contest.id,
          editionId: contest.edition.id,
          rulesetVersion: contest.rulesetVersion,
          title: contest.presentation?.title,
          officialUrl: contest.edition.source?.url,
          startAt: contest.edition.startAt,
          endAt: contest.edition.endAt,
          modes: [...contest.modes],
          bands: [...contest.bands],
          exchangeId: contest.exchange.id,
          exchangeSummary: contest.presentation?.exchange,
          completionId: contest.completion.id,
          ruleSummary: `${contest.presentation?.summary ?? `${contest.modes.join('/')} contest`}${operatingSummaryText}`,
          scoringSummary: contest.presentation?.scoring ?? `Scoring module: ${contest.scoring.id}`,
        },
        health: hostHealth.state === 'healthy'
          ? { state: 'healthy' as const, readable: true, writable: true, updatedAt: Date.now() }
          : hostHealth,
        settings: {
          value: sessionState.settings,
          valid: true,
          issues: [],
          fields: [],
        },
        score: {
          claimedScore: score.total,
          qsoPoints: score.qsoPoints,
          multiplierCount: score.multiplierCount,
          details: {
            moduleId: contest.scoring.id,
            summary: `${contest.presentation?.scoring ?? `Scoring module: ${contest.scoring.id}`}${operatingSummaryText}`,
            qsoCount: score.qsoCount,
            multiplierCount: score.multiplierCount,
            total: score.total,
          },
        },
        qsos: rows,
        review: {
          pendingCount: rows.filter((row) => row.status === 'review').length,
          issues,
        },
        import: { state: 'idle' as const },
        export: {
          formats: exporters.map((item) => ({
            id: item.id,
            label: item.label,
            extension: item.extension,
            enabled: true,
          })),
        },
        columns: [...columns],
      } satisfies ContestLogbookViewModel;
    },
    decode: decodeAction,
    handle: async (request, handlerContext) => {
      const operatorId = handlerContext.context.operator.id;
      await sessionReady.get(operatorId);
      const application = sessionBase.access(handlerContext.context as ContestSessionContext);
      const stateFacade = sessionBase.forOperator(operatorId);

      if (request.action === CONTEST_WORKBENCH_ACTIONS.saveSettings) {
        const nextSettings = request.payload as Readonly<Record<string, unknown>>;
        stateFacade.update((current) => ({ ...current, settings: nextSettings }));
        await stateFacade.flush();
        await application.notify('manual');
        return { saved: true };
      }

      if (request.action === CONTEST_WORKBENCH_ACTIONS.setQsoStatus) {
        const payload = request.payload as { qsoId: string; status: string };
        await application.transact((snapshot) => {
          const current = snapshot.records.find((record) => record.id === payload.qsoId);
          if (!current) throw new Error('contest_logbook_qso_not_found');
          const contestEntry: NonNullable<QSORecord['contestEntry']> = current.contestEntry
            ? {
                ...current.contestEntry,
                annotations: {
                  ...current.contestEntry.annotations,
                  status: payload.status,
                },
              }
            : {
                schemaVersion: 1,
                contestId: contest.id,
                editionId: contest.edition.id,
                rulesetVersion: contest.rulesetVersion,
                sent: defaultExchangeFields(current.myGrid, current.reportSent),
                received: defaultExchangeFields(current.grid, current.reportReceived),
                annotations: {
                  status: payload.status,
                  source: 'contest-logbook',
                },
              };
          return [{
            type: 'update',
            qsoId: current.id,
            updates: {
              contestEntry,
              contestId: current.contestId ?? contest.id,
            },
          }];
        }, { reason: 'review' });
        await refreshMessagePresentation(operatorId, handlerContext.context as ContestSessionContext);
        return { updated: true };
      }

      if (request.action === CONTEST_WORKBENCH_ACTIONS.previewImport) {
        const payload = request.payload as { path: string; fileName: string };
        const source = await handlerContext.request.files.read(payload.path);
        await handlerContext.request.files.delete(payload.path).catch(() => false);
        if (!source) throw new Error('contest_logbook_import_file_missing');
        const imported = parseContestAdifContent(source.toString('utf8'));
        const token = createImportToken();
        pendingImports.set(token, {
          operatorId: handlerContext.request.instanceTarget.kind === 'operator'
            ? handlerContext.request.instanceTarget.operatorId
            : '',
          pageSessionId: handlerContext.request.pageSessionId,
          records: imported,
          createdAt: Date.now(),
        });
        const importProjection = imported.map((record) => projectRecordToContestQso(contest, record));
        const importable = importProjection.filter(Boolean).length;
        return {
          token,
          fileName: payload.fileName,
          preview: {
            totalRead: imported.length,
            importable,
            review: importProjection.filter((qso) => qso?.status === 'review').length,
            duplicates: 0,
            rejected: imported.length - importable,
          },
        };
      }

      if (request.action === 'cancel-import') {
        pendingImports.delete((request.payload as { token: string }).token);
        return { cancelled: true };
      }

      if (request.action === CONTEST_WORKBENCH_ACTIONS.commitImport) {
        const token = (request.payload as { token: string }).token;
        const entry = pendingImports.get(token);
        const targetOpId = handlerContext.request.instanceTarget.kind === 'operator'
          ? handlerContext.request.instanceTarget.operatorId
          : '';
        if (
          !entry
          || entry.operatorId !== targetOpId
          || entry.pageSessionId !== handlerContext.request.pageSessionId
          || Date.now() - entry.createdAt > 15 * 60_000
        ) {
          throw new Error('contest_logbook_import_preview_expired');
        }
        await application.transact((snapshot) => {
          const existing = new Set(snapshot.records.map((record) => `${record.callsign}:${record.startTime}:${record.frequency}`));
          return entry.records.flatMap((record) => {
            if (!projectRecordToContestQso(contest, record)) return [];
            const decorated = decorateRecord(record);
            const key = `${decorated.callsign}:${decorated.startTime}:${decorated.frequency}`;
            return existing.has(key) ? [] : [{ type: 'add', record: decorated }];
          });
        }, { reason: 'import' });
        pendingImports.delete(token);
        await refreshMessagePresentation(operatorId, handlerContext.context as ContestSessionContext);
        return { imported: entry.records.length };
      }

      if (request.action === CONTEST_WORKBENCH_ACTIONS.export) {
        const formatId = (request.payload as { formatId: string }).formatId;
        const exporter = exporters.find((item) => item.id === formatId);
        if (!exporter) throw new Error('contest_logbook_export_format_unknown');
        const all = await application.query();
        if (formatId === 'adif') {
          return {
            fileName: `contest-${contest.id}.adi`,
            mediaType: 'text/plain',
            text: generateContestAdifFile(all),
          };
        }
        const projected = all.flatMap((record) => {
          const qso = projectRecordToContestQso(contest, record);
          return qso ? [qso] : [];
        });
        return {
          fileName: `contest-${contest.id}.${exporter.extension.replace(/^\./, '')}`,
          mediaType: exporter.mediaType ?? 'text/plain',
          text: formatFT8ContestSubmission(contest, projected, undefined),
        };
      }

      throw new Error(`contest_logbook_unknown_action:${request.action}`);
    },
  });

  function decorateRecord(record: QSORecord): QSORecord {
    const qso = projectRecordToContestQso(contest, record);
    if (qso?.sentExchange && qso.receivedExchange) {
      return {
        ...record,
        contestId: contest.id,
        contestEntry: envelope.create({
          sent: qso.sentExchange,
          received: qso.receivedExchange,
          annotations: { status: qso.status ?? 'included', source: 'contest-logbook' },
        }),
      };
    }
    return {
      ...record,
      contestId: contest.id,
      contestEntry: {
        schemaVersion: 1,
        contestId: contest.id,
        editionId: contest.edition.id,
        rulesetVersion: contest.rulesetVersion,
        sent: defaultExchangeFields(record.myGrid, record.reportSent),
        received: defaultExchangeFields(record.grid, record.reportReceived),
        annotations: { status: qso?.status ?? 'review', source: 'contest-logbook' },
      },
    };
  }

  const hooks: PluginHooks<ContestLogbookPermissions> = {
    async onQSOComplete(_record, context) {
      await refreshMessagePresentation(context.operator.id, context as ContestSessionContext);
      try {
        await sessionBase.access(context as ContestSessionContext).notify('transaction');
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'contest_session_not_open') throw error;
        context.log.debug('Contest logbook session is not open during QSO notification');
      }
      for (const page of context.ui.listActivePageSessions(pageId)) {
        context.ui.pushToSession(page.sessionId, 'stateChanged');
      }
      context.ui.refreshOperatorProjection();
    },
    async onConfigChange(_changes, context) {
      for (const page of context.ui.listActivePageSessions(pageId)) {
        context.ui.pushToSession(page.sessionId, 'stateChanged');
      }
      context.ui.refreshOperatorProjection();
    },
  };

  const defaultPage: PluginUIPageDescriptor = {
    id: pageId,
    title: 'contestLogTitle',
    entry: DEFAULT_CONTEST_LOGBOOK_ENTRY,
    accessScope: 'operator',
    resourceBinding: 'operator',
  };
  const defaultPanel: PluginPanelDescriptor = {
    id: DEFAULT_CONTEST_LOGBOOK_PANEL_ID,
    title: 'contestLogTitle',
    component: 'iframe',
    pageId,
    slot: 'operator-action',
    openMode: 'page',
    icon: 'file-lines',
  };

  return {
    settings: {},
    quickSettings: [],
    session,
    workbench,
    hooks,
    panels: [defaultPanel],
    ui: {
      dir: 'ui',
      pages: [defaultPage],
    },
    getMessagePresentation(operatorId) {
      return messagePresentations.get(operatorId);
    },
    decorateCompletion(effect: StrategyQSOCompletionEffect, context: StrategyPluginContext) {
      return {
        ...effect,
        record: decorateRecord(effect.record),
        destination: effect.destination ?? sessionBase.getDestination(context.operator.id),
      };
    },
  };
}
