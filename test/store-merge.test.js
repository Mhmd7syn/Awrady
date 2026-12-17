import test from 'node:test';
import assert from 'node:assert/strict';
import { AppStore, getUserStorageKey } from '../js/core/store.js';
import { APP_CONSTANTS } from '../js/config/constants.js';
import { awradyAPI } from '../js/api.js';

test('AppStore.mergeDayLog: returns cloud log when localLog is null or undefined', () => {
    const cloudRow = {
        date: '2026-11-22',
        task_progress: { t1: { achieved: 5, status: 'scheduled' } },
        prayer_extras: { task_fajr: { nawafel: 2, azkar: true } },
        total_score: 0.8,
        total_hours: 1.5
    };

    const merged = AppStore.mergeDayLog(null, cloudRow);
    assert.equal(merged.taskProgress.t1.achieved, 5);
    assert.equal(merged.prayerExtras.task_fajr.nawafel, 2);
});

test('AppStore.mergeDayLog: cloud record wins when localLog is not dirty', () => {
    const localLog = {
        taskProgress: { t1: { achieved: 1, status: 'scheduled' } },
        prayerExtras: { task_fajr: { nawafel: 0 } },
        _dirty: false
    };
    const cloudRow = {
        date: '2026-11-22',
        task_progress: { t1: { achieved: 4, status: 'scheduled' } },
        prayer_extras: { task_fajr: { nawafel: 2 } }
    };

    const merged = AppStore.mergeDayLog(localLog, cloudRow);
    assert.equal(merged.taskProgress.t1.achieved, 4);
    assert.equal(merged.prayerExtras.task_fajr.nawafel, 2);
    assert.equal(merged._loadedFromDB, true);
});

test('AppStore.mergeDayLog: preserves dirty local taskProgress over conflicting cloud values', () => {
    const localLog = {
        taskProgress: {
            t1: { achieved: 10, status: 'scheduled' },
            t2: { achieved: 1, status: 'scheduled' }
        },
        _dirty: true,
        _dirtyTasks: { t1: 1700000000000 }
    };
    const cloudRow = {
        date: '2026-11-22',
        task_progress: {
            t1: { achieved: 2, status: 'scheduled' },
            t2: { achieved: 5, status: 'scheduled' }
        },
        total_score: 0.5,
        total_hours: 2.0
    };

    const merged = AppStore.mergeDayLog(localLog, cloudRow);
    assert.equal(merged.taskProgress.t1.achieved, 10);
    assert.equal(merged.taskProgress.t2.achieved, 5);
    assert.equal(merged._dirty, true);
    assert.ok(merged._dirtyTasks.t1);
    assert.equal(merged.precomputedScore, undefined);
    assert.equal(merged.totalHours, undefined);
});

test('AppStore.mergeDayLog: overlays local prayerExtras only when _dirtyExtras is true', () => {
    const localLog = {
        taskProgress: { t1: { achieved: 3, status: 'scheduled' } },
        prayerExtras: { task_fajr: { nawafel: 4, azkar: true } },
        _dirty: true,
        _dirtyTasks: { t1: 1700000000000 },
        _dirtyExtras: true
    };
    const cloudRow = {
        date: '2026-11-22',
        task_progress: { t1: { achieved: 1, status: 'scheduled' } },
        prayer_extras: { task_fajr: { nawafel: 0, azkar: false }, task_dhuhr: { nawafel: 2 } }
    };

    const merged = AppStore.mergeDayLog(localLog, cloudRow);
    assert.equal(merged.prayerExtras.task_fajr.nawafel, 4);
    assert.equal(merged.prayerExtras.task_fajr.azkar, true);
    assert.equal(merged.prayerExtras.task_dhuhr.nawafel, 2);
});

test('getUserStorageKey: generates lowercase user-scoped keys for explicit, API, and guest users', () => {
    const prefix = APP_CONSTANTS.STORAGE_KEY;
    const prevUser = awradyAPI.currentUser;

    try {
        awradyAPI.currentUser = null;
        assert.equal(getUserStorageKey('Ahmed_Ali'), `${prefix}_ahmed_ali`);
        assert.equal(getUserStorageKey(), `${prefix}_user`);

        awradyAPI.currentUser = 'Mohamed';
        assert.equal(getUserStorageKey(), `${prefix}_mohamed`);
        assert.equal(getUserStorageKey('OverrideUser'), `${prefix}_overrideuser`);
    } finally {
        awradyAPI.currentUser = prevUser;
    }
});
