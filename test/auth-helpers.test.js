import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthManager } from '../js/components/auth-manager.js';

const manager = new AuthManager();

test('AuthManager._formatEmail: preserves valid emails and trims/lowercases', () => {
    assert.equal(manager._formatEmail('User@Example.COM'), 'user@example.com');
    assert.equal(manager._formatEmail('  ahmed.ali@gmail.com  '), 'ahmed.ali@gmail.com');
});

test('AuthManager._formatEmail: formats plain usernames to internal domain', () => {
    assert.equal(manager._formatEmail('Mohamed'), 'mohamed@awrady.internal');
    assert.equal(manager._formatEmail('  user_name-1.2  '), 'user_name-1.2@awrady.internal');
});

test('AuthManager._formatEmail: strips invalid characters and falls back for empty input', () => {
    assert.equal(manager._formatEmail('user!#$%name'), 'username@awrady.internal');
    assert.equal(manager._formatEmail('   '), 'user@awrady.internal');
    assert.equal(manager._formatEmail(''), 'user@awrady.internal');
    assert.equal(manager._formatEmail(null), 'user@awrady.internal');
});

test('AuthManager._extractUsername: prefers metadata.username when provided', () => {
    assert.equal(manager._extractUsername('foo@bar.com', { username: 'ali_99' }), 'ali_99');
});

test('AuthManager._extractUsername: extracts local part from email and trims whitespace', () => {
    assert.equal(manager._extractUsername('  omar@awrady.internal  '), 'omar');
    assert.equal(manager._extractUsername('sara.k@example.com'), 'sara.k');
    assert.equal(manager._extractUsername('  khaled  '), 'khaled');
    assert.equal(manager._extractUsername(''), '');
    assert.equal(manager._extractUsername(null), '');
});
