/**
 * ============================================================================
 * AWRAD PRO - OFFLINE STORE & SYNC MANAGER (AppStore)
 * Manages local cache, dirty mutation queue, and Supabase cloud sync handoff.
 * ============================================================================
 */

import { APP_CONSTANTS } from '../config/constants.js';
import { DEFAULT_TASKS } from '../config/default-data.js';
import { getLocalTodayString, getDayOfWeekAbbrev, getHijriDateDetails } from '../utils/date-utils.js';
import { rowToLog, getTaskNormalizedTarget } from './task-rules.js';
import { ScheduleEngine } from './schedule-engine.js';
import { ScoringEngine } from './scoring-engine.js';
import { AppState } from './state.js';
import { awradyAPI } from '../api.js';

const STORAGE_KEY = (typeof APP_CONSTANTS !== "undefined" && APP_CONSTANTS.STORAGE_KEY) || "awrady_app_data_v2";

// In-flight saving and queue flags
const _isSavingDay = {};
const _queuedSaveDay = {};
const _lastSavedCloudTimestamp = {};
const _dbCheckedDates = new Set();
const _dbSaveTimers = {};

/**
 * Single source of truth predicate to evaluate whether a day log has meaningful activity
 * @param {Object} log 
 * @returns {boolean}
 */
export function hasDayActivity(log) {
    if (!log) return false;
    const hasDirtyExtras = Boolean(log._dirtyExtras || log._dirtyExtrasTimestamp);
    const hasDirty = Boolean(log._dirty || (log._dirtyTasks && Object.keys(log._dirtyTasks).length > 0) || hasDirtyExtras);
    if (hasDirty) return true;
    const hasProgress = Boolean(log.taskProgress && Object.values(log.taskProgress).some(p => 
        (Number(p?.achieved) || 0) > 0 || p?.status === "disabled" || p?.status === "bonus" || p?._explicit
    ));
    if (hasProgress) return true;
    const hasExtras = Boolean(log.prayerExtras && Object.values(log.prayerExtras).some(v => 
        (Number(v?.nawafel) || 0) > 0 || Boolean(v?.azkar)
    ));
    if (hasExtras) return true;
    const hasScore = (Number(log.total_score ?? log.precomputedScore) || 0) > 0 || (Number(log.total_hours ?? log.totalHours) || 0) > 0;
    return hasScore;
}

function getActiveState() {
    if (typeof AppState !== "undefined" && AppState.getAppData) {
        return AppState.getAppData();
    }
    return (typeof window !== "undefined" ? window.appData : null) || { tasks: [], logs: {} };
}

function getActiveDate() {
    if (typeof AppState !== "undefined" && AppState.getCurrentDate) {
        return AppState.getCurrentDate();
    }
    return (typeof window !== "undefined" ? window.currentDateStr : null) || (typeof getLocalTodayString === "function" ? getLocalTodayString() : new Date().toISOString().slice(0, 10));
}

function safeUpdateCloudSyncUI(syncInfo) {
    if (typeof window !== "undefined" && typeof window.updateCloudSyncUI === "function") {
        try {
            window.updateCloudSyncUI(syncInfo);
        } catch (err) {
            console.warn("[AppStore] Failed to update cloud sync UI:", err);
        }
    }
}

export const AppStore = {
    /**
     * Computes user-scoped LocalStorage key
     */
    getUserStorageKey(username = null) {
        const u = (
            username ||
            awradyAPI?.currentUser ||
            (typeof window !== "undefined" && window.authManager && window.authManager.getCurrentUser?.()) ||
            "user"
        ).toLowerCase();
        return `${STORAGE_KEY}_${u}`;
    },

    /**
     * Loads cached data from LocalStorage into AppState
     */
    loadLocalState() {
        try {
            const appData = getActiveState();
            const userKey = this.getUserStorageKey();
            let localSaved = localStorage.getItem(userKey);

            // Seamless migration: If this user has no scoped data yet, adopt un-scoped guest data from this device
            if (!localSaved) {
                const legacyGuestKey = `${STORAGE_KEY}_primary_user`;
                const candidate = localStorage.getItem(legacyGuestKey) || localStorage.getItem(STORAGE_KEY);
                if (candidate) {
                    try {
                        const parsedCandidate = JSON.parse(candidate);
                        if (parsedCandidate && ((parsedCandidate.tasks && parsedCandidate.tasks.length > 0) || (parsedCandidate.logs && Object.keys(parsedCandidate.logs).length > 0))) {
                            localSaved = candidate;
                            localStorage.setItem(userKey, candidate);
                            localStorage.removeItem(legacyGuestKey);
                            localStorage.removeItem(STORAGE_KEY);
                        }
                    } catch (err) {
                        console.warn("[AppStore] Failed to migrate legacy guest storage:", err);
                    }
                }
            }

            if (localSaved) {
                const parsed = JSON.parse(localSaved);
                if (parsed) {
                    appData.tasks = (parsed.tasks && parsed.tasks.length > 0) 
                        ? parsed.tasks 
                        : ((typeof DEFAULT_TASKS !== "undefined" && DEFAULT_TASKS.length > 0) ? JSON.parse(JSON.stringify(DEFAULT_TASKS)) : []);
                    appData.logs = parsed.logs || {};

                    // 1. Clean up any zero-progress false bonus entries from local store
                    for (const dateStr in appData.logs) {
                        const log = appData.logs[dateStr];
                        if (log?.taskProgress) {
                            for (const tid in log.taskProgress) {
                                const tp = log.taskProgress[tid];
                                if (tp?.status === "bonus" && (Number(tp?.achieved) || 0) <= 0 && !tp?._explicit) {
                                    const task = (appData.tasks || []).find(t => t.id === tid);
                                    if (task && !task.isBonus) {
                                        delete log.taskProgress[tid];
                                    }
                                }
                            }
                        }
                    }

                    // 2. Clean up any empty ghost logs from local store
                    for (const dateStr in appData.logs) {
                        const log = appData.logs[dateStr];
                        if (!log) {
                            delete appData.logs[dateStr];
                            continue;
                        }
                        if (!hasDayActivity(log)) {
                            delete appData.logs[dateStr];
                        }
                    }
                }

                if (typeof AppState !== "undefined" && AppState.setAppData) {
                    AppState.setAppData(appData);
                }
            } else {
                appData.tasks = (typeof DEFAULT_TASKS !== "undefined" && DEFAULT_TASKS.length > 0)
                    ? JSON.parse(JSON.stringify(DEFAULT_TASKS))
                    : [];
                appData.logs = {};
                if (typeof AppState !== "undefined" && AppState.setAppData) {
                    AppState.setAppData(appData);
                }
            }
        } catch (e) {
            console.error("[AppStore] LocalStorage error:", e);
        }
    },

    /**
     * Persists in-memory AppState to LocalStorage
     */
    saveLocalState() {
        try {
            const appData = getActiveState();
            localStorage.setItem(this.getUserStorageKey(), JSON.stringify(appData));
        } catch (e) {
            console.error("[AppStore] Save to LocalStorage failed:", e);
        }
    },

    /**
     * Resets local application data to default tasks
     */
    loadDefaultAppData() {
        const defaults = typeof DEFAULT_TASKS !== "undefined" ? JSON.parse(JSON.stringify(DEFAULT_TASKS)) : [];
        if (typeof AppState !== "undefined" && AppState.resetState) {
            AppState.resetState(defaults);
        } else if (typeof window !== "undefined") {
            window.appData = {
                tasks: defaults,
                logs: {}
            };
        }
    },

    /**
     * Merges cloud daily_progress row with local log, protecting locally dirty tasks and extras
     * using updated_at and per-mutation timestamps.
     */
    mergeDayLog(localLog, cloudRow) {
        const cloudLog = typeof rowToLog === "function" ? rowToLog(cloudRow) : cloudRow;
        if (!localLog) return cloudLog;

        const dirtyTasks = localLog._dirtyTasks || {};
        const hasDirtyExtras = Boolean(localLog._dirtyExtras || localLog._dirtyExtrasTimestamp);
        const isDirty = Boolean(localLog._dirty || Object.keys(dirtyTasks).length > 0 || hasDirtyExtras);

        // If local log has no unsaved dirty modifications, cloud record is authoritative
        if (!isDirty) {
            return {
                ...cloudLog,
                _loadedFromDB: true
            };
        }

        const cloudUpdatedAt = Number(
            cloudLog.updatedAt || (cloudRow?.updated_at ? new Date(cloudRow.updated_at).getTime() : 0)
        ) || 0;
        const localUpdatedAt = Number(
            localLog.updatedAt || (localLog.updated_at ? new Date(localLog.updated_at).getTime() : 0)
        ) || 0;
        const dirtyExtrasTs = Number(
            localLog._dirtyExtrasTimestamp || (typeof localLog._dirtyExtras === "number" ? localLog._dirtyExtras : localUpdatedAt)
        ) || 0;

        // When locally dirty: Cloud is base, overlay ONLY pending dirty modifications that are not stale
        const mergedTaskProgress = { ...(cloudLog.taskProgress || {}) };
        const remainingDirtyTasks = {};

        for (const taskId in dirtyTasks) {
            const rawDirtyTs = dirtyTasks[taskId];
            if (!rawDirtyTs) continue;
            const dirtyTs = typeof rawDirtyTs === "number" ? rawDirtyTs : localUpdatedAt;

            // If cloud row is strictly newer than the local dirty mutation, cloud wins
            if (cloudUpdatedAt > 0 && dirtyTs > 0 && cloudUpdatedAt > dirtyTs) {
                continue;
            }

            if (
                localLog.taskProgress &&
                Object.prototype.hasOwnProperty.call(localLog.taskProgress, taskId) &&
                localLog.taskProgress[taskId] !== undefined
            ) {
                if (localLog.taskProgress[taskId] === null) {
                    delete mergedTaskProgress[taskId];
                } else {
                    mergedTaskProgress[taskId] = localLog.taskProgress[taskId];
                }
            } else {
                // Local deletion/reset while dirty: remove from merged progress and keep dirty intent
                delete mergedTaskProgress[taskId];
            }
            remainingDirtyTasks[taskId] = rawDirtyTs;
        }

        // Handle dirty prayer extras with per-prayer deletion tracking
        // localLog.prayerExtras is authoritative when dirty; cloud wins only if strictly newer
        let mergedPrayerExtras = { ...(cloudLog.prayerExtras || {}) };
        let remainingDirtyExtras = false;
        const localPrayerExtras = localLog.prayerExtras || {};
        const cloudPrayerExtras = cloudLog.prayerExtras || {};

        // Track which prayers were explicitly deleted locally (null/undefined in prayerExtras OR missing key when hasDirtyExtras)
        // When hasDirtyExtras is true, any prayer in cloud that's NOT in localPrayerExtras means local deletion intent
        const locallyDeletedPrayers = new Set();
        if (hasDirtyExtras) {
            // Any key in localLog.prayerExtras that's null/undefined means explicit deletion
            for (const prayerId in localPrayerExtras) {
                if (localPrayerExtras[prayerId] === null || localPrayerExtras[prayerId] === undefined) {
                    locallyDeletedPrayers.add(prayerId);
                }
            }
            // Also treat missing keys (present in cloud but not in local) as deletion intent
            // when hasDirtyExtras is true (since localPrayerExtras was explicitly modified)
            for (const prayerId in cloudPrayerExtras) {
                if (!(prayerId in localPrayerExtras)) {
                    locallyDeletedPrayers.add(prayerId);
                }
            }
        }

        if (hasDirtyExtras) {
            if (cloudUpdatedAt > 0 && dirtyExtrasTs > 0 && cloudUpdatedAt > dirtyExtrasTs) {
                // Cloud row is strictly newer than local extras mutation; keep cloud extras
                // but still honor locally deleted prayers
                for (const prayerId of locallyDeletedPrayers) {
                    delete mergedPrayerExtras[prayerId];
                }
                remainingDirtyExtras = locallyDeletedPrayers.size > 0;
            } else {
                // Local extras win: start from cloud, overlay local (including explicit null deletions)
                // AND honor missing-key deletions (prayers in cloud but not in local when dirty)
                mergedPrayerExtras = { ...(cloudLog.prayerExtras || {}) };
                for (const prayerId in localPrayerExtras) {
                    const localVal = localPrayerExtras[prayerId];
                    if (localVal === null || localVal === undefined) {
                        delete mergedPrayerExtras[prayerId];
                    } else {
                        mergedPrayerExtras[prayerId] = localVal;
                    }
                }
                // Also honor locally deleted prayers (missing keys in local when dirty)
                for (const prayerId of locallyDeletedPrayers) {
                    delete mergedPrayerExtras[prayerId];
                }
                remainingDirtyExtras = true;
            }
        }

        const isStillDirty = Object.keys(remainingDirtyTasks).length > 0 || remainingDirtyExtras;

        const mergedLog = {
            ...cloudLog,
            taskProgress: mergedTaskProgress,
            prayerExtras: mergedPrayerExtras,
            _dirty: isStillDirty,
            _dirtyTasks: remainingDirtyTasks,
            _loadedFromDB: true
        };

        if (remainingDirtyExtras) {
            mergedLog._dirtyExtras = localLog._dirtyExtras || true;
            if (dirtyExtrasTs > 0) {
                mergedLog._dirtyExtrasTimestamp = dirtyExtrasTs;
            }
        } else {
            delete mergedLog._dirtyExtras;
            delete mergedLog._dirtyExtrasTimestamp;
        }

        if (isStillDirty) {
            delete mergedLog.precomputedScore;
            delete mergedLog.totalHours;
        }

        return mergedLog;
    },

    /**
     * Pushes day progress to Supabase and resolves dirty mutation states
     */
    async pushDayToCloud(dateStr) {
        if (!awradyAPI?.client) return;
        const appData = getActiveState();
        const log = appData.logs?.[dateStr];
        if (!log) return;

        if (_isSavingDay[dateStr]) {
            _queuedSaveDay[dateStr] = true;
            return;
        }
        _isSavingDay[dateStr] = true;

        try {
            if (!hasDayActivity(log)) {
                log._dirty = false;
                return;
            }

            const saveStartTime = Date.now();
            const snapshottedDirtyTasks = { ...(log._dirtyTasks || {}) };
            const snapshottedDirtyExtras = Boolean(log._dirtyExtras || log._dirtyExtrasTimestamp);
            const snapshottedDirtyExtrasTs = Number(
                log._dirtyExtrasTimestamp || (typeof log._dirtyExtras === "number" ? log._dirtyExtras : 0)
            ) || saveStartTime;

            const prayerExtras = { ...(log.prayerExtras || {}) };
            delete prayerExtras._meta;

            if (!log.taskProgress) log.taskProgress = {};

            const dateContext = {
                dayAbbrev: typeof getDayOfWeekAbbrev === "function" ? getDayOfWeekAbbrev(dateStr) : "",
                hijriInfo: typeof getHijriDateDetails === "function" ? getHijriDateDetails(dateStr) : null
            };

            const taskProgress = {};

            (appData.tasks || []).forEach(t => {
                if (t.isArchived) return;

                const existing = log.taskProgress[t.id];
                const val = Number(existing?.achieved) || 0;
                const isDisabled = typeof ScheduleEngine !== "undefined" && ScheduleEngine.isTaskDisabledForDate(t, log, appData);
                const isExplicitBonus = Boolean(t.isBonus || (existing?.status === "bonus" && (val > 0 || existing?._explicit)));
                const isScheduled = typeof ScheduleEngine !== "undefined" && ScheduleEngine.isTaskScheduledForDate(t, dateStr, appData, val, dateContext);

                if (isScheduled || isDisabled || isExplicitBonus || val > 0) {
                    const status = isDisabled ? "disabled" : ((isExplicitBonus || (!isScheduled && val > 0)) ? "bonus" : "scheduled");
                    const normTarget = (status === "bonus" || status === "disabled")
                        ? 0
                        : (typeof getTaskNormalizedTarget === "function" ? getTaskNormalizedTarget(t, dateStr) : (Number(t.target) || 1));

                    const { hours: _h, score: _s, ...cleanExisting } = existing || {};
                    taskProgress[t.id] = {
                        ...cleanExisting,
                        target: normTarget,
                        achieved: val,
                        status
                    };
                }
            });

            log.taskProgress = taskProgress;

            const totalScore = typeof ScoringEngine !== "undefined" ? ScoringEngine.calculateDayScore(dateStr, appData, false) : 0;
            const totalHours = typeof ScoringEngine !== "undefined" ? ScoringEngine.calculateDayScore(dateStr, appData, true) : 0;

            const savedRow = await awradyAPI.saveDayProgress(dateStr, taskProgress, prayerExtras, { totalScore, totalHours });

            if (appData.logs?.[dateStr]) {
                const currentLog = appData.logs[dateStr];
                if (currentLog._dirtyTasks) {
                    for (const tid in snapshottedDirtyTasks) {
                        if (currentLog._dirtyTasks[tid] && currentLog._dirtyTasks[tid] <= (snapshottedDirtyTasks[tid] || saveStartTime)) {
                            delete currentLog._dirtyTasks[tid];
                        }
                    }
                }
                if (snapshottedDirtyExtras && (currentLog._dirtyExtras || currentLog._dirtyExtrasTimestamp)) {
                    const currentExtrasTs = Number(
                        currentLog._dirtyExtrasTimestamp || (typeof currentLog._dirtyExtras === "number" ? currentLog._dirtyExtras : 0)
                    ) || 0;
                    if (currentExtrasTs <= snapshottedDirtyExtrasTs) {
                        delete currentLog._dirtyExtras;
                        delete currentLog._dirtyExtrasTimestamp;
                    }
                }
                const hasRemainingDirtyTasks = currentLog._dirtyTasks && Object.keys(currentLog._dirtyTasks).length > 0;
                const hasRemainingDirtyExtras = Boolean(currentLog._dirtyExtras || currentLog._dirtyExtrasTimestamp);
                currentLog._dirty = hasRemainingDirtyTasks || hasRemainingDirtyExtras;

                if (!currentLog.taskProgress) currentLog.taskProgress = {};
                for (const tid in taskProgress) {
                    if (!currentLog._dirtyTasks?.[tid]) {
                        currentLog.taskProgress[tid] = taskProgress[tid];
                    }
                }

                if (!currentLog._dirty) {
                    currentLog.precomputedScore = totalScore;
                    currentLog.totalHours = totalHours;
                } else {
                    delete currentLog.precomputedScore;
                    delete currentLog.totalHours;
                }
                currentLog._loadedFromDB = true;
                if (savedRow?.updated_at) {
                    const updatedTs = new Date(savedRow.updated_at).getTime();
                    currentLog.updatedAt = updatedTs;
                    _lastSavedCloudTimestamp[dateStr] = updatedTs;
                }

                this.saveLocalState();
            }

            safeUpdateCloudSyncUI({
                state: "synced",
                message: "متزامن سحابياً مع Supabase 24/7"
            });
        } catch (e) {
            console.warn("[AppStore] Save progress error for", dateStr, e.message);
            safeUpdateCloudSyncUI({
                state: "offline",
                message: "وضع عدم الاتصال (محفوظ محلياً)"
            });
        } finally {
            _isSavingDay[dateStr] = false;
            // Use AppState.isDayDirty for authoritative dirty check including _dirtyExtras/_dirtyTasks
            const stillDirty = typeof AppState !== "undefined" && typeof AppState.isDayDirty === "function"
                ? AppState.isDayDirty(dateStr)
                : Boolean(appData.logs?.[dateStr]?._dirty);
            if (_queuedSaveDay[dateStr] || stillDirty) {
                _queuedSaveDay[dateStr] = false;
                if (_dbSaveTimers[dateStr]) clearTimeout(_dbSaveTimers[dateStr]);
                const debounceMs = (typeof APP_CONSTANTS !== "undefined" && APP_CONSTANTS.UI?.SAVE_DEBOUNCE_MS) || 350;
                _dbSaveTimers[dateStr] = setTimeout(() => {
                    delete _dbSaveTimers[dateStr];
                    this.pushDayToCloud(dateStr);
                }, debounceMs);
            }
        }
    },

    /**
     * Syncs all pending dirty dates to Supabase
     */
    async syncAllDirtyDays() {
        const appData = getActiveState();
        if (!awradyAPI?.client || !navigator.onLine || !appData.logs) return;
        const dirtyDates = Object.keys(appData.logs).filter(d => {
            const log = appData.logs[d];
            if (!log) return false;
            const hasDirtyTasks = Boolean(log._dirtyTasks && Object.keys(log._dirtyTasks).length > 0);
            const hasDirtyExtras = Boolean(log._dirtyExtras || log._dirtyExtrasTimestamp);
            return Boolean(log._dirty || hasDirtyTasks || hasDirtyExtras);
        });
        for (const d of dirtyDates) {
            await this.pushDayToCloud(d);
        }
    },

    /**
     * High-level save coordinator: saves locally immediately and debounces cloud push
     */
    saveData(immediate = false, targetDate = null) {
        const curDate = targetDate || getActiveDate();
        const appData = getActiveState();
        const log = appData.logs?.[curDate];
        const hasActivity = hasDayActivity(log);

        if (hasActivity && log) {
            log._dirty = true;
            delete log.precomputedScore;
            delete log.totalHours;
        }

        // 1. Offline resilient local backup
        this.saveLocalState();

        // 2. Direct database persistence via AwradyAPI
        if (awradyAPI?.client && hasActivity) {
            const executeDbSave = () => {
                delete _dbSaveTimers[curDate];
                this.pushDayToCloud(curDate);
            };

            if (immediate) {
                if (_dbSaveTimers[curDate]) {
                    clearTimeout(_dbSaveTimers[curDate]);
                    delete _dbSaveTimers[curDate];
                }
                executeDbSave();
            } else {
                if (_dbSaveTimers[curDate]) clearTimeout(_dbSaveTimers[curDate]);
                const debounceMs = (typeof APP_CONSTANTS !== "undefined" && APP_CONSTANTS.UI?.SAVE_DEBOUNCE_MS) || 350;
                _dbSaveTimers[curDate] = setTimeout(executeDbSave, debounceMs);
            }
        }
    },

    /**
     * Flush pending debounced saves immediately (e.g. before unload)
     */
    flush() {
        for (const dateStr in _dbSaveTimers) {
            clearTimeout(_dbSaveTimers[dateStr]);
            delete _dbSaveTimers[dateStr];
            this.pushDayToCloud(dateStr);
        }
        this.saveData(true);
    },

    /**
     * Non-blocking background fetch for a specific date's progress
     */
    async fetchDayProgress(dateStr, onComplete = null) {
        if (!awradyAPI?.client || _dbCheckedDates.has(dateStr)) return;
        const appData = getActiveState();
        if (appData.logs?.[dateStr]?._loadedFromDB) return;

        _dbCheckedDates.add(dateStr);
        try {
            const dayProgress = await awradyAPI.getDayProgress(dateStr);
            if (!appData.logs) appData.logs = {};
            if (dayProgress) {
                const localLog = appData.logs[dateStr];
                appData.logs[dateStr] = localLog
                    ? this.mergeDayLog(localLog, dayProgress)
                    : (typeof rowToLog === "function" ? rowToLog(dayProgress) : dayProgress);

                if (typeof onComplete === "function") {
                    onComplete(appData.logs[dateStr]);
                }
            } else if (appData.logs[dateStr]) {
                appData.logs[dateStr]._loadedFromDB = true;
            }
        } catch (err) {
            console.warn("[AppStore] Failed to fetch day progress from cloud:", err);
        }
    },

    /**
     * Initialize data lifecycle: LocalStorage -> Supabase Cloud Fetch -> Realtime
     */
    async initData() {
        const appData = getActiveState();

        // 1. ALWAYS load local storage first (instant UI + preserve offline changes)
        this.loadLocalState();

        // 2. Attempt cloud fetch & merge via direct Supabase API
        if (awradyAPI && awradyAPI.init()) {
            try {
                const results = await Promise.allSettled([
                    awradyAPI.getTasks(true),
                    awradyAPI.getAllProgress()
                ]);

                const tasks = results[0].status === "fulfilled" ? results[0].value : null;
                const allProgress = results[1].status === "fulfilled" ? results[1].value : null;

                if (tasks && tasks.length > 0) {
                    const localDailyMap = {};
                    (appData.tasks || []).forEach(t => {
                        if (t.dailyTargets && Object.keys(t.dailyTargets).length > 0) {
                            localDailyMap[t.id] = t.dailyTargets;
                        }
                    });
                    try {
                        const backupKey = APP_CONSTANTS.STORAGE_KEYS.DAILY_TARGETS_BACKUP;
                        const backupMap = JSON.parse(localStorage.getItem(backupKey) || "{}");
                        Object.assign(localDailyMap, backupMap);
                    } catch (err) {
                        console.warn("[AppStore] Failed to load daily targets backup:", err);
                    }

                    tasks.forEach(t => {
                        if ((!t.dailyTargets || Object.keys(t.dailyTargets).length === 0) && localDailyMap[t.id]) {
                            t.dailyTargets = localDailyMap[t.id];
                        }
                    });

                    const serverTaskIds = new Set(tasks.map(t => t.id));
                    // Retain only local tasks explicitly created offline with pending sync flag
                    const offlinePendingTasks = (appData.tasks || []).filter(t => !serverTaskIds.has(t.id) && t._pendingSync);
                    appData.tasks = [...tasks, ...offlinePendingTasks];

                    // Sync any pending tasks (created or modified offline) to cloud
                    const pendingTasks = (appData.tasks || []).filter(t => t._pendingSync);
                    if (pendingTasks.length > 0) {
                        pendingTasks.forEach(t => {
                            awradyAPI.saveTask(t).then(() => {
                                delete t._pendingSync;
                                this.saveLocalState();
                            }).catch((err) => {
                                console.warn("[AppStore] Failed to sync pending task:", err);
                            });
                        });
                    }
                } else if (tasks && tasks.length === 0 && appData.tasks && appData.tasks.length > 0) {
                    await awradyAPI.saveTasks(appData.tasks).catch((err) => {
                        console.warn("[AppStore] Failed to push initial local tasks:", err);
                    });
                }

                if (!appData.logs) appData.logs = {};

                if (allProgress && allProgress.length > 0) {
                    allProgress.forEach(row => {
                        if (hasDayActivity({ taskProgress: row.task_progress, prayerExtras: row.prayer_extras, total_score: row.total_score, total_hours: row.total_hours })) {
                            const localLog = appData.logs[row.date];
                            appData.logs[row.date] = localLog ? this.mergeDayLog(localLog, row) : (typeof rowToLog === "function" ? rowToLog(row) : row);
                        }
                    });
                } else if (allProgress && allProgress.length === 0 && appData.logs && Object.keys(appData.logs).length > 0) {
                    for (const dateStr in appData.logs) {
                        const log = appData.logs[dateStr];
                        if (log && ((log.precomputedScore || 0) > 0 || Object.keys(log.taskProgress || {}).length > 0)) {
                            this.pushDayToCloud(dateStr);
                        }
                    }
                }

                // Sync all dirty/pending offline days up to Supabase now that we are connected
                this.syncAllDirtyDays().catch((err) => {
                    console.warn("[AppStore] Failed to sync dirty days:", err);
                });

                // Seed default tasks to Supabase if database has 0 tasks
                if ((!appData.tasks || appData.tasks.length === 0) && typeof DEFAULT_TASKS !== "undefined" && DEFAULT_TASKS.length > 0) {
                    appData.tasks = JSON.parse(JSON.stringify(DEFAULT_TASKS));
                    for (const t of appData.tasks) {
                        await awradyAPI.saveTask(t).catch(e => console.warn("[AppStore] Seed task error:", e.message));
                    }
                }

                // Realtime WebSocket subscription
                awradyAPI.onUpdate((table, payload) => {
                    const curDate = getActiveDate();
                    const tblProgress = (typeof APP_CONSTANTS !== "undefined" && APP_CONSTANTS.DB?.TABLES?.PROGRESS) || "daily_progress";
                    const tblTasks = (typeof APP_CONSTANTS !== "undefined" && APP_CONSTANTS.DB?.TABLES?.TASKS) || "tasks";

                    if (table === tblProgress) {
                        const targetDate = payload.new?.date || payload.old?.date;
                        if (!targetDate) return;

                        if (payload.eventType === "DELETE") {
                            if (appData.logs?.[targetDate]) {
                                // Check for pending dirty state before dropping remote DELETE
                                const targetLog = appData.logs[targetDate];
                                const hasPendingDirty = typeof AppState !== "undefined" && typeof AppState.isDayDirty === "function"
                                    ? AppState.isDayDirty(targetDate)
                                    : Boolean(targetLog._dirty || (targetLog._dirtyTasks && Object.keys(targetLog._dirtyTasks).length > 0) || (targetLog._dirtyExtras || targetLog._dirtyExtrasTimestamp));
                                if (!hasPendingDirty) {
                                    delete appData.logs[targetDate];
                                    if (typeof ScoringEngine !== "undefined" && ScoringEngine.invalidateScoreCache) {
                                        ScoringEngine.invalidateScoreCache(targetDate, appData);
                                    }
                                }
                                if (targetDate === curDate) {
                                    if (typeof window !== "undefined" && typeof window.renderDailyView === "function") window.renderDailyView();
                                    if (typeof window !== "undefined" && typeof window.updateHeaderTodayScore === "function") window.updateHeaderTodayScore();
                                }
                            }
                            return;
                        }

                        if (targetDate === curDate) {
                            const row = payload.new;
                            if (!row) return;
                            if (!appData.logs) appData.logs = {};
                            const currentLog = appData.logs[curDate];
                            const hasDirty = Boolean(currentLog && (currentLog._dirty || (currentLog._dirtyTasks && Object.keys(currentLog._dirtyTasks).length > 0) || (currentLog._dirtyExtras || currentLog._dirtyExtrasTimestamp)));

                            const rowUpdatedAt = row.updated_at ? new Date(row.updated_at).getTime() : 0;
                            if (!hasDirty && _lastSavedCloudTimestamp[curDate] && Math.abs(rowUpdatedAt - _lastSavedCloudTimestamp[curDate]) < 2000) {
                                return;
                            }

                            appData.logs[curDate] = hasDirty
                                ? this.mergeDayLog(currentLog, row)
                                : (typeof rowToLog === "function" ? rowToLog(row) : row);

                            if (typeof ScoringEngine !== "undefined" && ScoringEngine.invalidateScoreCache) {
                                ScoringEngine.invalidateScoreCache(curDate, appData);
                            }

                            if (typeof window !== "undefined" && typeof window.renderDailyView === "function") window.renderDailyView();
                            if (typeof window !== "undefined" && typeof window.updateHeaderTodayScore === "function") window.updateHeaderTodayScore();
                        } else if (payload.new) {
                            const row = payload.new;
                            if (appData.logs?.[targetDate]) {
                                const targetLog = appData.logs[targetDate];
                                const hasDirty = Boolean(targetLog && (targetLog._dirty || (targetLog._dirtyTasks && Object.keys(targetLog._dirtyTasks).length > 0) || (targetLog._dirtyExtras || targetLog._dirtyExtrasTimestamp)));
                                appData.logs[targetDate] = hasDirty
                                    ? this.mergeDayLog(targetLog, row)
                                    : (typeof rowToLog === "function" ? rowToLog(row) : row);

                                if (typeof ScoringEngine !== "undefined" && ScoringEngine.invalidateScoreCache) {
                                    ScoringEngine.invalidateScoreCache(targetDate, appData);
                                }
                            }
                        }
                    } else if (table === tblTasks) {
                        if (payload.eventType === "DELETE") {
                            const deletedId = payload.old?.task_id;
                            if (deletedId) {
                                appData.tasks = (appData.tasks || []).filter(t => t.id !== deletedId);
                                if (typeof AppState !== "undefined" && AppState.setTasks) {
                                    AppState.setTasks(appData.tasks);
                                }
                                this.saveLocalState();
                            }
                        } else if (payload.new?.task_id) {
                            const row = payload.new;
                            const isLegacyArchived = Boolean(row.is_archived);
                            const isLegacyOneTime = row.schedule === "OneTime";
                            const isLegacyRamadan = row.schedule === "Ramadan";
                            const schedule = (isLegacyArchived || isLegacyOneTime || isLegacyRamadan || row.schedule === "Unscheduled")
                                ? "Unscheduled"
                                : (row.schedule || "Everyday");
                            const fields = {
                                name: row.name,
                                category: row.category,
                                subcategory: row.subcategory || null,
                                target: Number(row.target) || 1,
                                schedule,
                                isArchived: false,
                                totalAchieved: Number(row.total_achieved) || 0,
                                totalHours: Number(row.total_hours) || 0,
                                totalScore: Number(row.total_score) || 0
                            };
                            if (row.daily_targets) {
                                fields.dailyTargets = row.daily_targets;
                            }
                            if (!appData.tasks) appData.tasks = [];
                            const task = appData.tasks.find(t => t.id === row.task_id);
                            if (task) {
                                Object.assign(task, fields);
                            } else {
                                appData.tasks.push({ id: row.task_id, ...fields, createdAt: row.created_at });
                            }
                            if (typeof AppState !== "undefined" && AppState.setTasks) {
                                AppState.setTasks(appData.tasks);
                            }
                            this.saveLocalState();
                        }
                        if (typeof window !== "undefined" && typeof window.renderDailyView === "function") window.renderDailyView();
                        if (typeof window !== "undefined" && typeof window.renderTaskManager === "function") window.renderTaskManager();
                    }
                });

                safeUpdateCloudSyncUI({
                    state: navigator.onLine ? "synced" : "offline",
                    message: navigator.onLine ? "متزامن سحابياً مع Supabase 24/7" : "وضع عدم الاتصال"
                });
            } catch (err) {
                console.warn("[AppStore] Supabase initialization fallback:", err.message);
                safeUpdateCloudSyncUI({
                    state: "offline",
                    message: "وضع عدم الاتصال (محفوظ محلياً)"
                });
            }
        }

        // 3. Fallback defaults if still empty
        if (!appData.tasks || appData.tasks.length === 0) {
            if (typeof DEFAULT_TASKS !== "undefined") {
                appData.tasks = JSON.parse(JSON.stringify(DEFAULT_TASKS));
            }
        }

        if (typeof AppState !== "undefined" && AppState.setAppData) {
            AppState.setAppData(appData);
        }
        this.saveLocalState();
        if (typeof window !== "undefined" && typeof window.renderDailyView === "function") window.renderDailyView();
        if (typeof window !== "undefined" && typeof window.updateHeaderTodayScore === "function") window.updateHeaderTodayScore();
    }
};

export const getUserStorageKey = (u) => AppStore.getUserStorageKey(u);
export const loadLocalState = () => AppStore.loadLocalState();
export const saveData = (immediate, targetDate) => AppStore.saveData(immediate, targetDate);
export const pushDayToCloud = (d) => AppStore.pushDayToCloud(d);
export const syncAllDirtyDays = () => AppStore.syncAllDirtyDays();
export const loadDefaultAppData = () => AppStore.loadDefaultAppData();
export const initData = () => AppStore.initData();

// Expose backwards-compatible globals
if (typeof window !== "undefined") {
    window.AppStore = AppStore;
    window.getUserStorageKey = getUserStorageKey;
    window.loadLocalState = loadLocalState;
    window.saveData = saveData;
    window.pushDayToCloud = pushDayToCloud;
    window.syncAllDirtyDays = syncAllDirtyDays;
    window.loadDefaultAppData = loadDefaultAppData;
    window.initData = initData;
}
