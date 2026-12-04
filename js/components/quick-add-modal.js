/**
 * Quick-add modal
 */

import { AppState } from '../core/state.js';
import { ScheduleEngine } from '../core/schedule-engine.js';
import { getCategoryIconHtml } from './category-manager.js';
import { openTaskModal } from './task-modal.js';

let _qaCurrentFilter = "all";
let _quickAddInitialized = false;

const addBonusTaskToDate = (taskId, dateStr) => {
    if (typeof window !== "undefined" && typeof window.addBonusTaskToDate === "function") {
        window.addBonusTaskToDate(taskId, dateStr);
    }
};

export function initQuickAddModal() {
    if (_quickAddInitialized) return;
    const modal = document.getElementById("quick-add-modal");
    if (!modal) return;

    const step1 = document.getElementById("quick-add-step1");
    const step2 = document.getElementById("quick-add-step2-existing");

    // Wire step 1 → existing task picker
    const btnExisting = document.getElementById("btn-qa-existing");
    if (btnExisting) {
        btnExisting.addEventListener("click", () => {
            step1?.classList.add("hidden");
            step2?.classList.remove("hidden");
            populateQuickAddExistingList();
        });
    }

    // Wire step 1 → new task dialog (opens create task dialog immediately)
    const btnNew = document.getElementById("btn-qa-new");
    if (btnNew) {
        btnNew.addEventListener("click", () => {
            modal.classList.add("hidden");
            openTaskModal(null);
        });
    }

    // Wire back button
    const backBtn = document.getElementById("btn-qa-back-from-existing");
    if (backBtn) {
        backBtn.addEventListener("click", () => {
            step2?.classList.add("hidden");
            step1?.classList.remove("hidden");
        });
    }

    // Wire close button
    const closeBtn = document.getElementById("btn-close-quick-add-modal");
    if (closeBtn) {
        closeBtn.addEventListener("click", () => {
            modal.classList.add("hidden");
        });
    }

    // Filter chips
    const filterChips = document.querySelectorAll("#quick-add-filter-chips .qa-chip");
    filterChips.forEach(chip => {
        chip.addEventListener("click", () => {
            document.querySelectorAll("#quick-add-filter-chips .qa-chip").forEach(c => c.classList.remove("active"));
            chip.classList.add("active");
            _qaCurrentFilter = chip.getAttribute("data-filter") || "all";
            renderQuickAddExistingList();
        });
    });

    // Search input
    const searchInput = document.getElementById("quick-add-search-input");
    if (searchInput) {
        searchInput.addEventListener("input", () => {
            renderQuickAddExistingList();
        });
    }

    // Delegate pick button clicks on existing list
    const list = document.getElementById("quick-add-existing-list");
    if (list) {
        list.addEventListener("click", (e) => {
            const btn = e.target.closest(".btn-qa-pick");
            if (btn) {
                const taskId = btn.getAttribute("data-task-id");
                if (taskId) {
                    const currentDateStr = AppState.getCurrentDate();
                    addBonusTaskToDate(taskId, currentDateStr);
                    modal.classList.add("hidden");
                }
            }
        });
    }

    _quickAddInitialized = true;
}

export function openQuickAddModal() {
    initQuickAddModal();
    const modal = document.getElementById("quick-add-modal");
    if (!modal) return;

    // Reset to step 1
    const step1 = document.getElementById("quick-add-step1");
    const step2 = document.getElementById("quick-add-step2-existing");
    step1?.classList.remove("hidden");
    step2?.classList.add("hidden");

    _qaCurrentFilter = "all";
    const searchInput = document.getElementById("quick-add-search-input");
    if (searchInput) searchInput.value = "";
    document.querySelectorAll("#quick-add-filter-chips .qa-chip").forEach(chip => {
        chip.classList.toggle("active", chip.getAttribute("data-filter") === "all");
    });

    modal.classList.remove("hidden");
}

export function populateQuickAddExistingList() {
    initQuickAddModal();
    const searchInput = document.getElementById("quick-add-search-input");
    if (searchInput) {
        searchInput.value = "";
        setTimeout(() => searchInput.focus(), 50);
    }
    _qaCurrentFilter = "all";
    document.querySelectorAll("#quick-add-filter-chips .qa-chip").forEach(chip => {
        chip.classList.toggle("active", chip.getAttribute("data-filter") === "all");
    });
    renderQuickAddExistingList();
}

export function renderQuickAddExistingList() {
    const list = document.getElementById("quick-add-existing-list");
    if (!list) return;

    const curDate = AppState.getCurrentDate();
    const appData = AppState.getAppData();
    const term = (document.getElementById("quick-add-search-input")?.value || "").trim().toLowerCase();

    list.innerHTML = "";

    const allTasks = appData.tasks || [];
    const filtered = allTasks.filter(task => {
        const isArchived = !!task.isArchived;
        const isOneTime = !isArchived && (task.isOneTime || task.schedule === "OneTime");
        const isScheduled = !isArchived && !isOneTime;

        if (_qaCurrentFilter === "archived" && !isArchived) return false;
        if (_qaCurrentFilter === "onetime" && !isOneTime) return false;
        if (_qaCurrentFilter === "scheduled" && !isScheduled) return false;

        if (term) {
            const nameMatch = (task.name || "").toLowerCase().includes(term);
            const catMatch = (task.category || "").toLowerCase().includes(term);
            const subMatch = (task.subcategory || "").toLowerCase().includes(term);
            if (!nameMatch && !catMatch && !subMatch) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        list.innerHTML = `<div class="qa-empty-state"><i class="fa-solid fa-magnifying-glass qa-empty-icon"></i> لا توجد مهام مطابقة</div>`;
        return;
    }

    filtered.forEach(task => {
        const isArchived = !!task.isArchived;
        const isOneTime = !isArchived && (task.isOneTime || task.schedule === "OneTime");

        let typeBadgeHtml = `<span class="qa-type-badge is-scheduled">مجدول</span>`;
        if (isArchived) {
            typeBadgeHtml = `<span class="qa-type-badge is-archived">مؤرشف</span>`;
        } else if (isOneTime) {
            typeBadgeHtml = `<span class="qa-type-badge is-onetime">مرة واحدة</span>`;
        }

        const isAlreadyActive = ScheduleEngine.isVisibleOn(task, curDate, appData);
        const iconHtml = getCategoryIconHtml(task);
        const catInfo = `${task.category || 'عام'}${task.subcategory ? ' - ' + task.subcategory : ''}`;

        const row = document.createElement("div");
        row.className = `qa-task-item qa-task-row${isAlreadyActive ? " is-active" : ""}`;
        row.setAttribute("role", "listitem");
        row.setAttribute("data-task-id", task.id);

        row.innerHTML = `
            <div class="qa-task-main">
                <div class="qa-task-icon">${iconHtml}</div>
                <div class="qa-task-info">
                    <div class="qa-task-title-row">
                        <span class="qa-task-name">${task.name}</span>
                        ${typeBadgeHtml}
                    </div>
                    <span class="qa-task-cat">${catInfo}</span>
                </div>
            </div>
            <div class="qa-task-action">
                ${isAlreadyActive 
                    ? `<button class="btn-sm qa-btn-added" disabled><i class="fa-solid fa-check"></i> مضاف لليوم</button>`
                    : `<button class="btn-primary btn-sm btn-qa-pick qa-btn-pick" data-task-id="${task.id}"><i class="fa-solid fa-plus"></i> إضافة لليوم</button>`
                }
            </div>
        `;

        list.appendChild(row);
    });
}

if (typeof window !== "undefined") {
    window.initQuickAddModal = initQuickAddModal;
    window.openQuickAddModal = openQuickAddModal;
    window.populateQuickAddExistingList = populateQuickAddExistingList;
    window.renderQuickAddExistingList = renderQuickAddExistingList;
}
