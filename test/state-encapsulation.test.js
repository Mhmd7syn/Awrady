import test from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../js/core/state.js';
import { calculateTaskStatsForDates } from '../js/components/analytics-breakdown.js';
import { getActiveAppData } from '../js/components/pomodoro.js';
import { initQuickAddModal } from '../js/components/quick-add-modal.js';
import { addBonusTaskToDate } from '../js/components/task-manager.js';

test('analytics-breakdown: calculateTaskStatsForDates reads appData from AppState without global appData', () => {
    const task = { id: 't_encap_1', schedule: 'Everyday', target: 2, category: 'القرآن' };
    AppState.resetState([task]);
    const dayLog = AppState.ensureDayRecord('2026-11-20');
    dayLog.taskProgress[task.id] = { target: 2, achieved: 2, status: 'scheduled' };

    const stats = calculateTaskStatsForDates(task, ['2026-11-20']);
    assert.equal(stats.activeTimes, 1);
    assert.equal(stats.scheduledDaysCount, 1);
    assert.equal(stats.consistencyPct, 100);
});

test('pomodoro: getActiveAppData returns AppState.getAppData() without window.appData', () => {
    const task = { id: 't_pomo_1', schedule: 'Everyday', target: 30, unit: 'دقيقة', category: 'القرآن' };
    AppState.resetState([task]);

    const active = getActiveAppData();
    assert.strictEqual(active, AppState.getAppData());
    assert.equal(active.tasks.length, 1);
    assert.equal(active.tasks[0].id, 't_pomo_1');
});

test('quick-add-modal: module loads with direct task-manager import and addBonusTaskToDate updates AppState', () => {
    assert.equal(typeof initQuickAddModal, 'function');

    const task = { id: 't_qa_1', schedule: 'Mon', target: 1, category: 'الأذكار' };
    AppState.resetState([task]);

    addBonusTaskToDate(task.id, '2026-11-21');
    const log = AppState.getDayLog('2026-11-21');
    assert.equal(log?.taskProgress?.[task.id]?.status, 'bonus');
    assert.equal(log?.taskProgress?.[task.id]?._explicit, true);
});
