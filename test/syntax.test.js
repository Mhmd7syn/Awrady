import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectJsFiles(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectJsFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
            files.push(fullPath);
        }
    }
    return files;
}

test('Global Syntax: all JS files in js/ and test/ compile without syntax errors', () => {
    const jsFiles = [
        ...collectJsFiles(path.join(ROOT_DIR, 'js')),
        ...collectJsFiles(path.join(ROOT_DIR, 'test'))
    ];

    assert.ok(jsFiles.length > 0, 'Expected at least one JS file to validate');

    for (const filePath of jsFiles) {
        assert.doesNotThrow(() => {
            execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
        }, `Syntax check failed for ${path.relative(ROOT_DIR, filePath)}`);
    }
});
