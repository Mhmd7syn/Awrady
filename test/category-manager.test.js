import test from 'node:test';
import assert from 'node:assert/strict';
import { getCategoryIconHtml } from '../js/components/category-manager.js';
import { APP_CONSTANTS } from '../js/config/constants.js';
import { AppState } from '../js/core/state.js';

test('getCategoryIconHtml: resolves icons for known default categories', () => {
    AppState.resetState();
    assert.equal(getCategoryIconHtml({ category: 'صلاة' }), '<i class="fa-solid fa-person-praying"></i>');
    assert.equal(getCategoryIconHtml({ category: 'قرآن' }), '<i class="fa-solid fa-book-quran"></i>');
    assert.equal(getCategoryIconHtml({ category: 'شغل' }), '<i class="fa-solid fa-briefcase"></i>');
    assert.equal(getCategoryIconHtml({ category: 'مذاكرة' }), '<i class="fa-solid fa-graduation-cap"></i>');
});

test('getCategoryIconHtml: falls back to fa-tag for unknown, missing, or null task', () => {
    AppState.resetState();
    assert.equal(getCategoryIconHtml({ category: 'تصنيف_غير_موجود' }), '<i class="fa-solid fa-tag"></i>');
    assert.equal(getCategoryIconHtml({}), '<i class="fa-solid fa-tag"></i>');
    assert.equal(getCategoryIconHtml(null), '<i class="fa-solid fa-tag"></i>');
    assert.equal(getCategoryIconHtml(undefined), '<i class="fa-solid fa-tag"></i>');
});

test('getCategoryIconHtml: normalizes missing fa- prefix and falls back when category has no icon', () => {
    AppState.resetState();
    const origLen = APP_CONSTANTS.CATEGORIES.length;
    APP_CONSTANTS.CATEGORIES.push(
        { name: 'مخصص', icon: 'star' },
        { name: 'بدون_أيقونة' }
    );

    try {
        assert.equal(getCategoryIconHtml({ category: 'مخصص' }), '<i class="fa-solid fa-star"></i>');
        assert.equal(getCategoryIconHtml({ category: 'بدون_أيقونة' }), '<i class="fa-solid fa-tag"></i>');
    } finally {
        APP_CONSTANTS.CATEGORIES.length = origLen;
    }
});
