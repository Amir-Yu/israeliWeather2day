'use strict';
// relativeTimeLabel from js/timeline.js (a classic page script), pulled out without running the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'ha-addon', 'israeli_weather', 'app', 'js', 'timeline.js'), 'utf8');
const fn = src.match(/^function relativeTimeLabel[\s\S]*?^}/m)[0];
const relativeTimeLabel = new Function(fn + '; return relativeTimeLabel;')();

const NOW = Date.UTC(2026, 11, 8, 17, 30);
const at = min => (NOW + min * 60000) / 1000;

test('within 5 minutes of now is "Now"', () => {
    assert.strictEqual(relativeTimeLabel(at(0), NOW), 'Now');
    assert.strictEqual(relativeTimeLabel(at(-5), NOW), 'Now');
    assert.strictEqual(relativeTimeLabel(at(4.6), NOW), 'Now');
});

test('past frames count down, forecast frames count up', () => {
    assert.strictEqual(relativeTimeLabel(at(-10), NOW), '−10 min');
    assert.strictEqual(relativeTimeLabel(at(20), NOW), '+20 min');
});

test('an hour or more shows hours', () => {
    assert.strictEqual(relativeTimeLabel(at(-60), NOW), '−1 h');
    assert.strictEqual(relativeTimeLabel(at(-80), NOW), '−1 h 20 min');
    assert.strictEqual(relativeTimeLabel(at(125), NOW), '+2 h 5 min');
});
