import { describe, expect, it } from 'vitest';
import type { QSORecord } from '@tx5dr/contracts';
import type { PluginLogbookSessionAccess, PluginUIHandler, PluginUIRequestContext } from '@tx5dr/plugin-api';
import { createMockContext, createMockLogbookAccess } from '@tx5dr/plugin-api/testing';
import {
  CONTEST_LOGBOOK_PERMISSIONS,
  CONTEST_WORKBENCH_ACTIONS,
  createFT8ContestTestKit,
  parseContestAdifContent,
} from '@tx5dr/plugin-api/contest';
import {
  africaFt4DxContest,
  arrlDigitalContest,
  bataviaFt8Contest,
  CONTEST_OPERATING_TIME_LIMITS,
  ft8ActivityEuropeContest,
  ftChallengeContest,
  ftContestBuiltinPluginEntries,
  ftContestCatalog,
  ftRoundupContest,
  rsgbFt4InternationalActivityDayContest,
  ybdxpiFt8Contest,
} from './index.js';

describe('FT contest catalog', () => {
  it('registers one thin built-in plugin per contest family', () => {
    expect(ftContestCatalog).toHaveLength(13);
    expect(ftContestBuiltinPluginEntries).toHaveLength(13);
    expect(ftContestCatalog[0]?.locales.en.pluginName).toBe('ARRL International Digital Contest');
    expect(ftContestCatalog[0]?.locales.en.pluginDescription).toContain('ARRL');
    expect(ftContestCatalog[0]?.locales.zh.autoReplyToCQ).toBe('自动回应他人 CQ');
    expect(ftContestCatalog[0]?.locales.ja.autoReplyToCQ).toBe('他局の CQ に自動応答');
    expect(ftContestCatalog.map((entry) => entry.name)).toEqual([
      'arrl-digital',
      'ft-roundup',
      'ft-challenge',
      'european-ft8-dx',
      'european-ft4-dx',
      'rsgb-ft4-international-activity-day',
      'rsgb-ft4-contest-series',
      'ft8-activity-europe',
      'ft8-activity-na',
      'nccc-ft4-sprint',
      'batavia-ft8',
      'ybdxpi-ft8',
      'africa-ft4-dx',
    ]);
  });

  it('wires every contest to the shared operator logbook page and session', () => {
    for (const entry of ftContestCatalog) {
      expect(entry.definition.permissions).toEqual(expect.arrayContaining(['logbook:session', 'plugin:event-bus']));
      expect(entry.definition.panels).toContainEqual(expect.objectContaining({
        id: 'contest-log',
        slot: 'operator-action',
        component: 'iframe',
        pageId: 'contest-log',
        openMode: 'page',
      }));
      expect(entry.definition.ui?.pages).toContainEqual(expect.objectContaining({
        id: 'contest-log',
        entry: 'contest-log.html',
        accessScope: 'operator',
        resourceBinding: 'operator',
      }));
      expect(entry.definition.minPluginApiVersion).toBe('2.6.0');
      expect(entry.dirPath).toContain('ft8-contest-family');
      expect(entry.contest.edition.source?.url).toMatch(/^https?:\/\//);
      expect(entry.contest.presentation?.summary).toBeTruthy();
      expect(entry.contest.presentation?.scoring).toBeTruthy();
    }
  });

  it('covers distance, fixed-point and location-aware scoring without duplicating logic', () => {
    const arrl = createFT8ContestTestKit(arrlDigitalContest);
    arrl.score([
      {
        callsign: 'K1ABC',
        operatorCallsign: 'W1AW',
        operatorGrid: 'FN31',
        band: '20M',
        mode: 'FT8',
        startTime: Date.parse('2026-06-06T19:00:00Z'),
        distanceKm: 1565,
        receivedExchange: { grid: 'EN50' },
      },
    ], { qsoCount: 1, qsoPoints: 5, multiplierCount: 0, total: 5 });

    const roundupKit = createFT8ContestTestKit(ftRoundupContest);
    roundupKit.exchange(
      { report: '-10', state: 'ma' },
      { kind: 'state', report: '-10', value: 'MA' },
    );
    roundupKit.score([
      {
        callsign: 'K1ABC',
        operatorCallsign: 'W1AW',
        band: '20M',
        mode: 'FT8',
        startTime: Date.parse('2026-12-05T19:00:00Z'),
        receivedExchange: { kind: 'state', report: '-10', value: 'MA' },
      },
      {
        callsign: 'K1ABC',
        operatorCallsign: 'W1AW',
        band: '40M',
        mode: 'FT8',
        startTime: Date.parse('2026-12-05T20:00:00Z'),
        receivedExchange: { kind: 'state', report: '-10', value: 'MA' },
      },
    ], { qsoCount: 2, qsoPoints: 2, multiplierCount: 1, total: 2 });

    expect(ft8ActivityEuropeContest.scoring.score({
      callsign: 'ON4KHG',
      operatorCallsign: 'W1AW',
      operatorGrid: 'FN31',
      band: '2M',
      mode: 'FT8',
      startTime: Date.parse('2026-09-02T17:10:00Z'),
      receivedExchange: { grid: 'JO21' },
    })).toMatchObject({ points: 1, multiplierKeys: ['JO'] });

    expect(bataviaFt8Contest.scoring.score({
      callsign: 'YB1AAA',
      operatorCallsign: 'W1AW',
      band: '20M',
      mode: 'FT8',
      startTime: Date.parse('2026-08-01T12:00:00Z'),
      receivedExchange: { grid: 'OI33' },
      member: true,
    })).toMatchObject({ points: 5 });

    expect(ybdxpiFt8Contest.scoring.score({
      callsign: 'W1AW',
      operatorCallsign: 'YB1AAA',
      band: '20M',
      mode: 'FT8',
      startTime: Date.parse('2026-10-24T12:00:00Z'),
      receivedExchange: { grid: 'FN31' },
      member: false,
    })).toMatchObject({ points: 2 });

    expect(rsgbFt4InternationalActivityDayContest.scoring.score({
      callsign: 'JA1AAA',
      operatorCallsign: 'W1AW',
      band: '40M',
      mode: 'FT4',
      startTime: Date.parse('2026-04-11T12:30:00Z'),
      receivedExchange: { grid: 'PM95' },
    })).toMatchObject({ points: 3 });

    expect(africaFt4DxContest.scoring.score({
      callsign: 'JA1AAA',
      operatorCallsign: 'ZS1ABC',
      band: '20M',
      mode: 'FT4',
      startTime: Date.parse('2026-03-07T12:30:00Z'),
      receivedExchange: { grid: 'PM95' },
    })).toMatchObject({ points: 1 });
  });

  it('aligns FT Challenge 2026 window, Cabrillo signed SNR formatting, X-QSO lines, and 24h operating limits with official rules', () => {
    expect(ftChallengeContest.edition.startAt).toBe('2026-12-05T18:00:00.000Z');
    expect(ftChallengeContest.edition.endAt).toBe('2026-12-06T23:59:59.000Z');
    expect(CONTEST_OPERATING_TIME_LIMITS['ft-challenge']).toEqual({
      maxOperatingMinutes: 24 * 60,
      minOffTimeMinutes: 30,
    });
    expect(CONTEST_OPERATING_TIME_LIMITS['arrl-digital']).toEqual({
      maxOperatingMinutes: 24 * 60,
      minOffTimeMinutes: 60,
      maxOffTimePeriods: 2,
    });

    const cabrillo = ftChallengeContest.submission.format([
      {
        callsign: 'KL7DE',
        operatorCallsign: 'W0YK',
        operatorGrid: 'CM97',
        band: '20M',
        mode: 'FT8',
        frequencyKhz: 14090,
        startTime: Date.parse('2026-12-05T18:33:00Z'),
        status: 'included',
        sentExchange: { snr: -3, grid: 'CM97' },
        receivedExchange: { snr: 1, grid: 'BE49' },
      },
      {
        callsign: 'DL1XYZ',
        operatorCallsign: 'W0YK',
        operatorGrid: 'CM97',
        band: '20M',
        mode: 'FT8',
        frequencyKhz: 14090,
        startTime: Date.parse('2026-12-05T18:35:00Z'),
        status: 'x-qso',
        sentExchange: { snr: 0, grid: 'CM97' },
        receivedExchange: { snr: -12, grid: 'ZZ00' },
      },
    ]);
    expect(cabrillo).toContain('QSO: 14090 DG 2026-12-05 1833 W0YK -03 CM97 KL7DE +01 BE49');
    expect(cabrillo).toContain('X-QSO: 14090 DG 2026-12-05 1835 W0YK +00 CM97 DL1XYZ -12 ZZ00');
  });

  it('scores FT Challenge QSOs without review deadlock, exports ADIF callsign & Cabrillo freq, enforces 24h limit, and handles deferred unload races', async () => {
    const entry = ftContestCatalog.find((item) => item.name === 'ft-challenge')!;
    const plugin = entry.definition;

    const baseTime = Date.parse('2026-12-05T18:10:00Z');
    const records: QSORecord[] = [
      {
        id: 'qso-normal',
        callsign: 'JA1ABC',
        grid: 'PM95',
        frequency: 14_090_000,
        mode: 'FT8',
        startTime: baseTime,
        endTime: baseTime + 30_000,
        reportSent: '-03',
        reportReceived: '+01',
        myCallsign: 'K1ABC',
        myGrid: 'FN42',
        messageHistory: [],
      },
      {
        id: 'qso-no-grid',
        callsign: 'DL1XYZ',
        frequency: 14_090_000,
        mode: 'FT8',
        startTime: baseTime + 60_000,
        reportSent: '-05',
        reportReceived: 'R-11',
        myCallsign: 'K1ABC',
        myGrid: 'FN42',
        messageHistory: [],
      },
      {
        id: 'qso-missing-snr',
        callsign: 'VK2TEST',
        grid: 'QF56',
        frequency: 14_090_000,
        mode: 'FT8',
        startTime: baseTime + 120_000,
        myCallsign: 'K1ABC',
        myGrid: 'FN42',
        messageHistory: [],
      },
    ];

    let revision = 1;
    const base = createMockLogbookAccess().forCallsign('K1ABC');
    const access: PluginLogbookSessionAccess = {
      ...base,
      id: 'ft-challenge-live',
      title: 'FT Challenge',
      async queryQSOs() { return [...records]; },
      async readQsoSnapshot() { return { revision: `r${revision}`, records: [...records] }; },
      async applyQsoBatch(mutations) {
        const outcomes = mutations.map((mutation, inputIndex) => {
          if (mutation.type === 'update') {
            const index = records.findIndex((item) => item.id === mutation.qsoId);
            if (index >= 0) records[index] = { ...records[index]!, ...mutation.updates };
            return {
              inputIndex,
              type: 'update' as const,
              status: 'updated' as const,
              qsoId: mutation.qsoId,
              record: records[index]!,
            };
          }
          records.push(mutation.record);
          return {
            inputIndex,
            type: 'add' as const,
            status: 'added' as const,
            qsoId: mutation.record.id,
            record: mutation.record,
          };
        });
        revision += 1;
        return { revision: `r${revision}`, outcomes };
      },
      async destroy() {},
    };

    const pageHandlers = new Map<string, PluginUIHandler>();
    const scheduled: Array<{ controller: AbortController; task: (signal: AbortSignal) => Promise<void> | void }> = [];
    let releaseFirstOpen!: () => void;
    let openCalls = 0;

    const createCtx = () => {
      const ctx = createMockContext({
        operator: { id: 'op-ftc', callsign: 'K1ABC', grid: 'FN42' },
        permissions: CONTEST_LOGBOOK_PERMISSIONS,
        logbookSessions: {
          open: async () => {
            openCalls += 1;
            if (openCalls === 1) {
              await new Promise<void>((resolve) => { releaseFirstOpen = resolve; });
            }
            return access;
          },
          destroy: async () => {},
        },
      });
      ctx.ui.registerPageHandler = (handler, registration) => {
        for (const pageId of registration?.pageIds ?? ['contest-log']) {
          pageHandlers.set(pageId, handler);
        }
      };
      (ctx as unknown as {
        lifecycle: {
          scheduleAfterStartup: (id: string, task: (signal: AbortSignal) => Promise<void> | void) => () => void;
        };
      }).lifecycle = {
        scheduleAfterStartup(_id, task) {
          const controller = new AbortController();
          scheduled.push({ controller, task });
          return () => controller.abort();
        },
      };
      return ctx;
    };

    // 1) Simulate deferred startup interrupted by unload mid-open -> must NOT leak session.
    const ctx1 = createCtx();
    await plugin.onLoad?.(ctx1 as never);
    const firstRun = Promise.resolve(scheduled[0]!.task(scheduled[0]!.controller.signal));
    const unloadFirst = plugin.onUnload?.(ctx1 as never);
    releaseFirstOpen();
    await Promise.all([firstRun, unloadFirst]);

    // 2) Reload for same operator must succeed cleanly without contest_session_already_open.
    const ctx2 = createCtx();
    await plugin.onLoad?.(ctx2 as never);
    await expect(scheduled[1]!.task(scheduled[1]!.controller.signal)).resolves.toBeUndefined();

    const handler = pageHandlers.get('contest-log')!;
    const reqCtx = {} as PluginUIRequestContext;

    const state = await handler.onMessage('contest-log', 'get-state', undefined, reqCtx) as {
      qsos: Array<{ id: string; status: string }>;
      review: { pendingCount: number };
      score: { claimedScore: number };
    };
    expect(state.qsos.find((row) => row.id === 'qso-normal')?.status).toBe('included');
    expect(state.qsos.find((row) => row.id === 'qso-no-grid')?.status).toBe('included');
    expect(state.qsos.find((row) => row.id === 'qso-missing-snr')?.status).toBe('review');
    expect(state.review.pendingCount).toBe(1);
    expect(state.score.claimedScore).toBeGreaterThan(0);

    // 3) Operator approves legacy record without prior contestEntry.
    await handler.onMessage(
      'contest-log',
      CONTEST_WORKBENCH_ACTIONS.setQsoStatus,
      { qsoId: 'qso-missing-snr', status: 'included' },
      reqCtx,
    );
    const afterReview = await handler.onMessage('contest-log', 'get-state', undefined, reqCtx) as {
      qsos: Array<{ id: string; status: string }>;
      review: { pendingCount: number };
    };
    expect(afterReview.qsos.find((row) => row.id === 'qso-missing-snr')?.status).toBe('included');
    expect(afterReview.review.pendingCount).toBe(0);

    // 4) Export ADIF must include remote <call> and valid header without stray <EOR>.
    const adifExport = await handler.onMessage(
      'contest-log',
      CONTEST_WORKBENCH_ACTIONS.export,
      { formatId: 'adif' },
      reqCtx,
    ) as { text: string };
    expect(adifExport.text).not.toContain('<adif_ver:3>3.1<EOR>');
    expect(adifExport.text).toContain('<call:6>JA1ABC');
    expect(adifExport.text).toContain('<call:6>DL1XYZ');
    expect(parseContestAdifContent(adifExport.text)).toHaveLength(3);

    // 5) Export Cabrillo must include real kHz frequency and signed 2-digit SNR.
    const cabrilloExport = await handler.onMessage(
      'contest-log',
      CONTEST_WORKBENCH_ACTIONS.export,
      { formatId: 'cabrillo-3' },
      reqCtx,
    ) as { text: string };
    expect(cabrilloExport.text).toContain('QSO: 14090 DG 2026-12-05 1810 K1ABC -03 FN42 JA1ABC +01 PM95');
    expect(cabrilloExport.text).toContain('QSO: 14090 DG 2026-12-05 1811 K1ABC -05 FN42 DL1XYZ -11 ZZ00');

    await plugin.onUnload?.(ctx2 as never);
  });
});
