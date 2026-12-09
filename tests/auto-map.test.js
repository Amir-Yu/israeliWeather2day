'use strict';
// isDaylight / resolveMapType from js/map.js (a classic page script), pulled out without running the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'ha-addon', 'israeli_weather', 'app', 'js', 'map.js'), 'utf8');
const pick = name => src.match(new RegExp(`^function ${name}[\\s\\S]*?^}`, 'm'))[0];
const { isDaylight, resolveMapType } = new Function(
    pick('isDaylight') + '\n' + pick('resolveMapType') + '; return { isDaylight, resolveMapType };')();

const TLV = [32.08, 34.78];

test('Tel Aviv winter: day at noon, night in the evening and before dawn', () => {
    assert.strictEqual(isDaylight(...TLV, new Date(Date.UTC(2026, 11, 9, 10, 0))), true);   // 12:00 IST
    assert.strictEqual(isDaylight(...TLV, new Date(Date.UTC(2026, 11, 9, 15, 30))), false); // 17:30 IST, sunset ~16:37
    assert.strictEqual(isDaylight(...TLV, new Date(Date.UTC(2026, 11, 9, 3, 30))), false);  // 05:30 IST, sunrise ~06:24
    assert.strictEqual(isDaylight(...TLV, new Date(Date.UTC(2026, 11, 9, 5, 0))), true);    // 07:00 IST
});

test('Tel Aviv summer: still light at 19:30 IDT, dark at 20:30', () => {
    assert.strictEqual(isDaylight(...TLV, new Date(Date.UTC(2026, 5, 21, 16, 30))), true);  // sunset ~19:50 IDT
    assert.strictEqual(isDaylight(...TLV, new Date(Date.UTC(2026, 5, 21, 17, 30))), false);
});

test('polar day and polar night do not throw', () => {
    assert.strictEqual(isDaylight(80, 0, new Date(Date.UTC(2026, 5, 21, 0, 0))), true);
    assert.strictEqual(isDaylight(80, 0, new Date(Date.UTC(2026, 11, 21, 12, 0))), false);
});

test('resolveMapType: auto follows daylight, others pass through, unknown falls back to street', () => {
    const noon = new Date(Date.UTC(2026, 11, 9, 10, 0)), evening = new Date(Date.UTC(2026, 11, 9, 18, 0));
    assert.strictEqual(resolveMapType('auto', ...TLV, noon), 'street');
    assert.strictEqual(resolveMapType('auto', ...TLV, evening), 'dark');
    assert.strictEqual(resolveMapType('satellite', ...TLV, evening), 'satellite');
    assert.strictEqual(resolveMapType('dark', ...TLV, noon), 'dark');
    assert.strictEqual(resolveMapType('bogus', ...TLV, noon), 'street');
});
