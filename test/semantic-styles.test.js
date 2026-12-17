import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Refactored components avoid static inline style attributes and DOM style mutations', () => {
    const files = [
        'js/components/quick-add-modal.js',
        'js/components/task-manager.js',
        'js/components/task-modal.js'
    ];

    for (const file of files) {
        const content = readRepoFile(file);
        assert.equal(/style\s*=/.test(content), false, `${file} must not contain inline style="..." attributes`);
        assert.equal(/\.style\./.test(content), false, `${file} must not mutate DOM .style properties`);
    }

    const dailyContent = readRepoFile('js/components/daily-view.js');
    const inlineStyleMatches = dailyContent.match(/style="[^"]*"/g) || [];
    for (const match of inlineStyleMatches) {
        assert.match(
            match,
            /^style="width:\s*\$\{Math\.min\(100,\s*progressPct\)\}%[;"]/,
            `Unexpected inline style in daily-view.js: ${match}`
        );
    }

    const domStyleMatches = dailyContent.match(/\.style\.[a-zA-Z]+/g) || [];
    for (const match of domStyleMatches) {
        assert.equal(match, '.style.width', `Unexpected .style mutation in daily-view.js: ${match}`);
    }
});

test('Semantic CSS classes and design tokens exist in daily.css and modals.css', () => {
    const dailyCss = readRepoFile('css/daily.css');
    const modalsCss = readRepoFile('css/modals.css');

    const expectedDailyClasses = [
        '.daily-empty-state',
        '.btn-reenable-all',
        '.cat-count-badge',
        '.toggle-chevron.is-expanded',
        '.tag-badge.tag-bonus',
        '.tag-badge.tag-coincidence',
        '.time-input-pill.is-compact',
        '.over-target-badge',
        '.btn-reenable-task'
    ];
    for (const cls of expectedDailyClasses) {
        assert.equal(dailyCss.includes(cls), true, `daily.css missing ${cls}`);
    }

    const expectedModalClasses = [
        '.daily-targets-badge.is-empty',
        '.qa-empty-state',
        '.qa-type-badge.is-scheduled',
        '.qa-type-badge.is-archived',
        '.qa-type-badge.is-onetime',
        '.qa-task-main',
        '.qa-btn-added',
        '.qa-btn-pick'
    ];
    for (const cls of expectedModalClasses) {
        assert.equal(modalsCss.includes(cls), true, `modals.css missing ${cls}`);
    }

    assert.equal(dailyCss.includes('var(--gold-primary)'), true);
    assert.equal(dailyCss.includes('var(--emerald-primary)'), true);
    assert.equal(dailyCss.includes('var(--danger-primary)'), true);
    assert.equal(modalsCss.includes('var(--gold-primary)'), true);
    assert.equal(modalsCss.includes('var(--emerald-primary)'), true);
    assert.equal(modalsCss.includes('var(--danger-primary)'), true);
});
