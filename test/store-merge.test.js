import test from 'node:test';
import assert from 'node:assert/strict';
import { AppStore, hasDayActivity } from '../js/core/store.js';
import { AppState } from '../js/core/state.js';
import { awradyAPI } from '../js/api.js';
import { ScoringEngine } from '../js/core/scoring-engine.js';

const DATE = '2026-12-15';
const T_OLD = new Date('2026-12-15T08:00:00Z').getTime();
const T_MID = new Date('2026-12-15T10:00:00Z').getTime();
const T_NEW = new Date('2026-12-15T12:00:00Z').getTime();

function makeCloudRow(overrides = {}) {
    return {
        date: DATE,
        updated_at: new Date(T_MID).toISOString(),
        total_score: 0.5,
        total_hours: 1.5,
        task_progress: { t1: { achieved: 1, target: 1, status: 'scheduled' } },
        prayer_extras: { task_fajr: { nawafel: 2, azkar: false } },
        ...overrides
    };
}

test('hasDayActivity: returns true for _dirtyExtras or _dirtyExtrasTimestamp', () => {
    assert.equal(hasDayActivity({ _dirtyExtras: true }), true);
    assert.equal(hasDayActivity({ _dirtyExtrasTimestamp: T_MID }), true);
    assert.equal(hasDayActivity({ prayerExtras: {}, taskProgress: {} }), false);
});

test('AppState: markExtrasDirty, clearExtrasDirty, clearTaskDirty, and isDayDirty', () => {
    AppState.resetState();
    assert.equal(AppState.isDayDirty(DATE), false);

    AppState.markExtrasDirty(DATE, T_MID);
    assert.equal(AppState.isDayDirty(DATE), true);
    const log = AppState.getDayLog(DATE);
    assert.equal(log._dirtyExtras, true);
    assert.equal(log._dirtyExtrasTimestamp, T_MID);

    // clearTaskDirty must preserve _dirty when extras remain dirty
    AppState.markTaskDirty(DATE, 't1', T_NEW);
    AppState.clearTaskDirty(DATE, 't1');
    assert.equal(log._dirty, true);
    assert.equal(AppState.isDayDirty(DATE), true);

    // clearExtrasDirty clears flags and resets _dirty when no dirty tasks remain
    AppState.clearExtrasDirty(DATE);
    assert.equal(log._dirtyExtras, undefined);
    assert.equal(log._dirtyExtrasTimestamp, undefined);
    assert.equal(log._dirty, false);
    assert.equal(AppState.isDayDirty(DATE), false);
});

test('mergeDayLog: clean local log accepts authoritative cloud row', () => {
    const localLog = {
        taskProgress: { t1: { achieved: 0, target: 1, status: 'scheduled' } },
        prayerExtras: {},
        _dirty: false,
        _dirtyTasks: {}
    };
    const merged = AppStore.mergeDayLog(localLog, makeCloudRow());
    assert.equal(merged._loadedFromDB, true);
    assert.equal(merged.taskProgress.t1.achieved, 1);
    assert.equal(merged.prayerExtras.task_fajr.nawafel, 2);
});

test('mergeDayLog: newer local dirty task wins over older cloud row', () => {
    const localLog = {
        taskProgress: { t1: { achieved: 2, target: 2, status: 'scheduled' } },
        prayerExtras: {},
        _dirty: true,
        _dirtyTasks: { t1: T_NEW }
    };
    const merged = AppStore.mergeDayLog(localLog, makeCloudRow());
    assert.equal(merged.taskProgress.t1.achieved, 2);
    assert.equal(merged._dirty, true);
    assert.equal(merged._dirtyTasks.t1, T_NEW);
    assert.equal(merged.precomputedScore, undefined);
    assert.equal(merged.totalHours, undefined);
});

test('mergeDayLog: stale local dirty task is discarded when cloud updated_at is newer', () => {
    const localLog = {
        taskProgress: { t1: { achieved: 0, target: 1, status: 'scheduled' } },
        prayerExtras: {},
        _dirty: true,
        _dirtyTasks: { t1: T_OLD }
    };
    const merged = AppStore.mergeDayLog(localLog, makeCloudRow());
    assert.equal(merged.taskProgress.t1.achieved, 1);
    assert.equal(Object.keys(merged._dirtyTasks).length, 0);
    assert.equal(merged._dirty, false);
    assert.equal(merged.precomputedScore, 0.5);
});

test('mergeDayLog: dirty task deletion/reset removes entry and preserves dirty intent', () => {
    const localLog = {
        taskProgress: { t1: null },
        prayerExtras: {},
        _dirty: true,
        _dirtyTasks: { t1: T_NEW }
    };
    const merged = AppStore.mergeDayLog(localLog, makeCloudRow());
    assert.equal('t1' in merged.taskProgress, false);
    assert.equal(merged._dirtyTasks.t1, T_NEW);
    assert.equal(merged._dirty, true);

    const localMissing = {
        taskProgress: {},
        prayerExtras: {},
        _dirty: true,
        _dirtyTasks: { t1: T_NEW }
    };
    const mergedMissing = AppStore.mergeDayLog(localMissing, makeCloudRow());
    assert.equal('t1' in mergedMissing.taskProgress, false);
    assert.equal(mergedMissing._dirtyTasks.t1, T_NEW);
    assert.equal(mergedMissing._dirty, true);
});

test('mergeDayLog: _dirtyExtras alone triggers merge, preserved when newer, cleared when stale', () => {
    const newerExtrasLog = {
        taskProgress: {},
        prayerExtras: { task_fajr: { nawafel: 4, azkar: true } },
        _dirty: false,
        _dirtyTasks: {},
        _dirtyExtras: true,
        _dirtyExtrasTimestamp: T_NEW
    };
    const kept = AppStore.mergeDayLog(newerExtrasLog, makeCloudRow());
    assert.equal(kept.prayerExtras.task_fajr.nawafel, 4);
    assert.equal(kept.prayerExtras.task_fajr.azkar, true);
    assert.equal(kept._dirtyExtras, true);
    assert.equal(kept._dirtyExtrasTimestamp, T_NEW);
    assert.equal(kept._dirty, true);
    assert.equal(kept.precomputedScore, undefined);
    assert.equal(kept.totalHours, undefined);

    const staleExtrasLog = {
        taskProgress: {},
        prayerExtras: { task_fajr: { nawafel: 0, azkar: false } },
        _dirty: true,
        _dirtyTasks: {},
        _dirtyExtras: true,
        _dirtyExtrasTimestamp: T_OLD
    };
    const discarded = AppStore.mergeDayLog(staleExtrasLog, makeCloudRow());
    assert.equal(discarded.prayerExtras.task_fajr.nawafel, 2);
    assert.equal(discarded._dirtyExtras, undefined);
    assert.equal(discarded._dirtyExtrasTimestamp, undefined);
    assert.equal(discarded._dirty, false);
});

test('pushDayToCloud: clears _dirtyExtras cleanly and preserves concurrent edits', async () => {
    const origClient = awradyAPI.client;
    const origSave = awradyAPI.saveDayProgress;
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const timers = [];

    globalThis.setTimeout = (fn) => { timers.push(fn); return timers.length; };
    globalThis.clearTimeout = () => {};
    awradyAPI.client = {};

    try {
        // Case 1: no concurrent edit during save -> clears _dirtyExtras
        AppState.resetState([{ id: 't1', schedule: 'Everyday', target: 1 }]);
        const log1 = AppState.ensureDayRecord(DATE);
        log1.prayerExtras = { task_fajr: { nawafel: 2, azkar: true } };
        AppState.markExtrasDirty(DATE, T_MID);
        awradyAPI.saveDayProgress = async () => ({ updated_at: new Date(T_MID).toISOString() });

        await AppStore.pushDayToCloud(DATE);
        assert.equal(log1._dirtyExtras, undefined);
        assert.equal(log1._dirtyExtrasTimestamp, undefined);
        assert.equal(log1._dirty, false);

        // Case 2: concurrent extras edit during in-flight save -> preserves _dirtyExtras
        AppState.resetState([{ id: 't1', schedule: 'Everyday', target: 1 }]);
        const log2 = AppState.ensureDayRecord(DATE);
        log2.prayerExtras = { task_fajr: { nawafel: 2, azkar: false } };
        AppState.markExtrasDirty(DATE, T_MID);
        awradyAPI.saveDayProgress = async () => {
            log2.prayerExtras.task_fajr.azkar = true;
            AppState.markExtrasDirty(DATE, T_NEW);
            return { updated_at: new Date(T_MID).toISOString() };
        };

        await AppStore.pushDayToCloud(DATE);
        assert.equal(log2._dirtyExtras, true);
        assert.equal(log2._dirtyExtrasTimestamp, T_NEW);
        assert.equal(log2._dirty, true);
        assert.equal(log2.precomputedScore, undefined);
        assert.equal(timers.length > 0, true);
    } finally {
        awradyAPI.client = origClient;
        awradyAPI.saveDayProgress = origSave;
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
    }
});

test('mergeDayLog: removePrayerExtras (local null deletion) is honored during merge when local wins', () => {
    const localLog = {
        taskProgress: {},
        prayerExtras: {
            task_fajr: null, // explicit deletion via removePrayerExtras
            task_dhuhr: { nawafel: 2, azkar: true } // another extra modified
        },
        _dirty: true,
        _dirtyTasks: {},
        _dirtyExtras: true,
        _dirtyExtrasTimestamp: T_NEW
    };
    const cloudRow = makeCloudRow({
        prayer_extras: {
            task_fajr: { nawafel: 1, azkar: false }, // cloud has fajr
            task_dhuhr: { nawafel: 1, azkar: false }  // cloud has old dhuhr
        },
        updated_at: new Date(T_MID).toISOString()
    });
    const merged = AppStore.mergeDayLog(localLog, cloudRow);
    // Fajr was explicitly deleted locally (null) -> should be removed from merged
    assert.equal('task_fajr' in merged.prayerExtras, false);
    // Dhuhr was modified locally -> local wins (T_NEW > T_MID)
    assert.equal(merged.prayerExtras.task_dhuhr.nawafel, 2);
    assert.equal(merged.prayerExtras.task_dhuhr.azkar, true);
    assert.equal(merged._dirtyExtras, true);
    assert.equal(merged._dirtyExtrasTimestamp, T_NEW);
    assert.equal(merged._dirty, true);
});

test('mergeDayLog: removePrayerExtras (local null deletion) is honored when cloud is newer but prayer was deleted locally', () => {
    const localLog = {
        taskProgress: {},
        prayerExtras: {
            task_fajr: null // explicit deletion
        },
        _dirty: true,
        _dirtyTasks: {},
        _dirtyExtras: true,
        _dirtyExtrasTimestamp: T_OLD // local extras timestamp is OLD
    };
    const cloudRow = makeCloudRow({
        prayer_extras: {
            task_fajr: { nawafel: 1, azkar: false } // cloud has fajr
        },
        updated_at: new Date(T_NEW).toISOString() // cloud is NEWER
    });
    const merged = AppStore.mergeDayLog(localLog, cloudRow);
    // Even though cloud is newer, explicit local deletion should be honored
    assert.equal('task_fajr' in merged.prayerExtras, false);
    assert.equal(merged._dirtyExtras, true); // dirty preserved because of deletion intent
    assert.equal(merged._dirty, true);
});

test('mergeDayLog: local missing key (not in prayerExtras) treated as deletion when dirty', () => {
    const localLog = {
        taskProgress: {},
        prayerExtras: {}, // fajr missing entirely
        _dirty: true,
        _dirtyTasks: {},
        _dirtyExtras: true,
        _dirtyExtrasTimestamp: T_NEW
    };
    const cloudRow = makeCloudRow({
        prayer_extras: {
            task_fajr: { nawafel: 1, azkar: false }
        },
        updated_at: new Date(T_MID).toISOString()
    });
    const merged = AppStore.mergeDayLog(localLog, cloudRow);
    // Missing key with dirty extras = deletion intent
    assert.equal('task_fajr' in merged.prayerExtras, false);
    assert.equal(merged._dirtyExtras, true);
});

test('realtime: non-curDate update uses mergeDayLog when dirty', () => {
    const targetDate = '2026-12-14';
    AppState.resetState([{ id: 't1', schedule: 'Everyday', target: 1 }]);

    // Setup local log with dirty extras
    const log = AppState.ensureDayRecord(targetDate);
    log.prayerExtras = { task_fajr: { nawafel: 2, azkar: true } };
    log._dirty = true;
    log._dirtyExtras = true;
    log._dirtyExtrasTimestamp = T_NEW;

    const cloudRow = {
        new: {
            date: targetDate,
            updated_at: new Date(T_MID).toISOString(),
            total_score: 0.5,
            total_hours: 1.5,
            task_progress: { t1: { achieved: 1, target: 1, status: 'scheduled' } },
            prayer_extras: { task_fajr: { nawafel: 1, azkar: false } }
        }
    };

    // Simulate realtime handler for non-curDate
    const appData = AppState.getAppData();
    const targetLog = appData.logs[targetDate];
    const hasDirty = Boolean(targetLog && (targetLog._dirty || (targetLog._dirtyTasks && Object.keys(targetLog._dirtyTasks).length > 0) || (targetLog._dirtyExtras || targetLog._dirtyExtrasTimestamp)));

    appData.logs[targetDate] = hasDirty
        ? AppStore.mergeDayLog(targetLog, cloudRow.new)
        : (typeof require('../js/core/task-rules.js').rowToLog === "function" ? require('../js/core/task-rules.js').rowToLog(cloudRow.new) : cloudRow.new);

    // Local dirty extras should win (T_NEW > T_MID)
    assert.equal(appData.logs[targetDate].prayerExtras.task_fajr.nawafel, 2);
    assert.equal(appData.logs[targetDate].prayerExtras.task_fajr.azkar, true);
    assert.equal(appData.logs[targetDate]._dirty, true);
});

test('realtime: DELETE with pending dirty state preserves local log', () => {
    const targetDate = '2026-12-14';
    AppState.resetState([{ id: 't1', schedule: 'Everyday', target: 1 }]);

    // Setup local log with dirty task
    const log = AppState.ensureDayRecord(targetDate);
    log.taskProgress = { t1: { achieved: 2, target: 1, status: 'scheduled' } };
    log._dirty = true;
    log._dirtyTasks = { t1: T_NEW };

    const initialLog = { ...log };

    // Simulate realtime DELETE handler
    const appData = AppState.getAppData();
    const targetLog = appData.logs[targetDate];
    const hasPendingDirty = AppState.isDayDirty(targetDate);

    if (!hasPendingDirty) {
        delete appData.logs[targetDate];
    }

    // Log should be preserved because it has pending dirty state
    assert.equal(targetDate in appData.logs, true);
    assert.equal(appData.logs[targetDate].taskProgress.t1.achieved, 2);
});

test('realtime: DELETE without pending dirty state removes local log', () => {
    const targetDate = '2026-12-14';
    AppState.resetState([{ id: 't1', schedule: 'Everyday', target: 1 }]);

    // Setup CLEAN local log (no dirty state)
    const log = AppState.ensureDayRecord(targetDate);
    log.taskProgress = { t1: { achieved: 1, target: 1, status: 'scheduled' } };
    log._dirty = false;
    log._dirtyTasks = {};
    log._loadedFromDB = true;
    log.precomputedScore = 0.5;

    // Simulate realtime DELETE handler
    const appData = AppState.getAppData();
    const targetLog = appData.logs[targetDate];
    const hasPendingDirty = AppState.isDayDirty(targetDate);

    if (!hasPendingDirty) {
        delete appData.logs[targetDate];
    }

    // Log should be removed because it's clean
    assert.equal(targetDate in appData.logs, false);
});

test('ScoringEngine.calculateDayScore: includes _dirtyExtras/_dirtyExtrasTimestamp in dirty check', () => {
    const DATE = '2026-12-15';
    AppState.resetState([{ id: 't1', schedule: 'Everyday', target: 1 }]);

    // Clean log with score
    const log = AppState.ensureDayRecord(DATE);
    log.taskProgress = { t1: { achieved: 1, target: 1, status: 'scheduled' } };
    log.precomputedScore = 0.8;
    log.totalHours = 1.0;
    log._loadedFromDB = true;
    log._dirty = false;
    log._dirtyTasks = {};
    log._dirtyExtras = undefined;
    log._dirtyExtrasTimestamp = undefined;

    const appData = AppState.getAppData();
    const scoreClean = ScoringEngine.calculateDayScore(DATE, appData);
    assert.equal(scoreClean, 0.8); // Uses cached score

    // Now add dirty extras
    log._dirtyExtras = true;
    log._dirtyExtrasTimestamp = Date.now();
    log._dirty = true;

    const scoreDirty = ScoringEngine.calculateDayScore(DATE, appData);
    assert.notEqual(scoreDirty, 0.8); // Recalculates because dirty
});
