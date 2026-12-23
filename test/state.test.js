import test from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../js/core/state.js';

test('AppState: active date management and subscription', () => {
    const initialDate = AppState.getCurrentDate();
    const baselineDate = initialDate === '2020-01-01' ? '2020-01-02' : '2020-01-01';
    AppState.setCurrentDate(baselineDate);

    let notifiedDate = null;
    const unsubscribe = AppState.onDateChange((d) => {
        notifiedDate = d;
    });

    const nextDate = '2020-01-03';
    AppState.setCurrentDate(nextDate);
    assert.equal(AppState.getCurrentDate(), nextDate);
    assert.equal(notifiedDate, nextDate);

    unsubscribe();
    const thirdDate = '2020-01-04';
    AppState.setCurrentDate(thirdDate);
    assert.equal(AppState.getCurrentDate(), thirdDate);
    assert.equal(notifiedDate, nextDate, 'Unsubscribed listener must not be called');
});

test('AppState: task list management and state change subscription', () => {
    let changeEvent = null;
    const unsubscribe = AppState.onStateChange((type, payload) => {
        changeEvent = { type, payload };
    });

    const tasks = [
        { id: 't1', name: 'قراءة القرآن' },
        { id: 't2', name: 'أذكار الصباح' }
    ];

    AppState.setTasks(tasks);
    assert.equal(AppState.getTasks().length, 2);
    assert.equal(changeEvent?.type, 'tasks');
    assert.equal(changeEvent?.payload.length, 2);

    unsubscribe();
});

test('AppState: dirty task tracking per date', () => {
    AppState.resetState();
    const date = '2026-11-22';

    assert.equal(AppState.isDayDirty(date), false);

    AppState.markTaskDirty(date, 't1');
    assert.equal(AppState.isDayDirty(date), true);

    const log = AppState.getDayLog(date);
    assert.ok(log._dirtyTasks?.t1);

    AppState.clearTaskDirty(date, 't1');
    assert.equal(AppState.isDayDirty(date), false);
});

test('AppState: ensureDayRecord creates log structure with scheduled tasks', () => {
    AppState.resetState([
        { id: 't1', schedule: 'Everyday', target: 5 }
    ]);
    const date = '2026-11-22';
    const log = AppState.ensureDayRecord(date);

    assert.ok(log);
    assert.ok(log.taskProgress);
    assert.ok(log.prayerExtras);
    assert.equal(log.taskProgress.t1?.status, 'scheduled');
});
