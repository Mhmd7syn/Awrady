import test from 'node:test';
import assert from 'node:assert/strict';
import { AppStore, hasDayActivity } from '../js/core/store.js';
import { AppState } from '../js/core/state.js';
import { awradyAPI } from '../js/api.js';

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
