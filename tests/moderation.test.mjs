import assert from 'node:assert/strict';
import { moderate, tooSoon } from '../js/moderation.js';

const badWords = ['fuck', 'shit', '傻逼', 'くそ', '幹你'];

assert.equal(moderate('わしが知っておるんじゃ', { badWords }).ok, true);
assert.equal(moderate('  你好　世界  ', { badWords }).text, '你好 世界');
assert.equal(moderate('ｆｕｃｋ', { badWords }).ok, false);
assert.equal(moderate('fu\u200bck', { badWords }).ok, false);
assert.equal(moderate('這是傻逼', { badWords }).ok, false);
assert.equal(moderate('去看 http://evil.com/x', { badWords }).ok, false);
assert.equal(moderate('www.spam.test 不行'.replace('test', 'com'), { badWords }).ok, false);
assert.equal(moderate('x'.repeat(41), { badWords, maxChars: 40 }).reason, 'long');
assert.equal(moderate('鄭（2007）正答率', { badWords }).ok, true);
assert.equal(tooSoon(1000, 1500, 0), false);
assert.equal(tooSoon(1000, 2000, 5000), true);
assert.equal(tooSoon(1000, 7000, 5000), false);
console.log('moderation ok');
