process.env.TZ = 'Asia/Jerusalem';
const test = require('node:test');
const assert = require('node:assert');
const { loadNowcast } = require('../ha-addon/israeli_weather/app/tools/nowcast-core');
const { intensityOf, computeStates, entityDefs, MODEL_CONFIDENCE } = require('../ha-addon/israeli_weather/app/runner/entities');

const NC = loadNowcast({ imsBase: 'https://ims.gov.il' });
const NOW = Date.UTC(2026, 11, 6, 10, 0, 0);
const MIN = 60000;

function withNow(fn) {
    const orig = Date.now;
    Date.now = () => NOW;
    try { return fn(); } finally { Date.now = orig; }
}
// 5-min radar slots for 1 h, then 15-min model slots up to 12 h.
function build(wetAt = {}) {
    const slots = [];
    let t = NOW;
    for (let i = 0; i < 12; i++, t += 5 * MIN) {
        const w = wetAt[i];
        slots.push({ time: new Date(t), dur: 5, mm: w ? 0.2 : 0, wet: !!w, src: 'radar', frac: w ? w.frac : 0 });
    }
    while (t < NOW + 12 * 3600 * MIN) {
        const w = wetAt[`m${(t - NOW) / MIN}`];
        slots.push({ time: new Date(t), dur: 15, mm: w ? 0.5 : 0, wet: !!w, src: 'model' });
        t += 15 * MIN;
    }
    return slots;
}
const run = (slots, o = {}) => withNow(() => computeStates(NC, { slots, radarOk: o.radarOk !== false }, null, NOW, o.opts));

test('all dry', () => {
    const s = run(build());
    assert.strictEqual(s.raining, false);
    assert.strictEqual(s.starts_in, null);
    assert.strictEqual(s.stops_in, null);
    assert.strictEqual(s.confidence, null);
    assert.strictEqual(s.rain_soon, false);
    assert.strictEqual(s.intensity, 'none');
});

test('radar wet at +10 min, frac 0.6 -> rain_soon', () => {
    const s = run(build({ 2: { frac: 0.6 } }));
    assert.strictEqual(s.starts_in, 10);
    assert.strictEqual(s.confidence, 60);
    assert.strictEqual(s.rain_soon, true);
    assert.strictEqual(s.intensity, 'light');
});

test('frac 0.4 -> not rain_soon', () => {
    const s = run(build({ 2: { frac: 0.4 } }));
    assert.strictEqual(s.confidence, 40);
    assert.strictEqual(s.rain_soon, false);
});

test('model slot at +90 min', () => {
    const s = run(build({ m90: true }));
    assert.strictEqual(s.starts_in, 90);
    assert.strictEqual(s.confidence, MODEL_CONFIDENCE);
    assert.strictEqual(s.confidence, 30);
    assert.strictEqual(s.rain_soon, false);
});

test('raining now, dry from +45 min', () => {
    const w = {};
    for (let i = 0; i < 9; i++) w[i] = { frac: 0.8 };
    const s = run(build(w));
    assert.strictEqual(s.raining, true);
    assert.strictEqual(s.starts_in, 0);
    assert.strictEqual(s.stops_in, 45);
});

test('summary truncated to 255', () => {
    const fake = { ...NC, describeRain: () => ({ headline: 'x'.repeat(300), detail: 'd' }) };
    const s = withNow(() => computeStates(fake, { slots: build(), radarOk: true }, null, NOW));
    assert.strictEqual(s.summary.length, 255);
});

test('attributes slots limited to 6 h, source, ims, updated', () => {
    const slots = build();
    const s = run(slots);
    assert.ok(s.attributes.slots.length > 0);
    assert.ok(s.attributes.slots.every(x => new Date(x.time).getTime() < NOW + 6 * 3600 * MIN));
    assert.strictEqual(typeof s.attributes.slots[0].time, 'string');
    assert.strictEqual('frac' in s.attributes.slots[0], true);
    const last = s.attributes.slots[s.attributes.slots.length - 1];
    assert.strictEqual('frac' in last, false);
    assert.strictEqual(s.attributes.source, 'radar+model');
    assert.strictEqual(run(slots, { radarOk: false }).attributes.source, 'model only');
    assert.strictEqual(s.attributes.ims, null);
    assert.strictEqual(s.attributes.updated, new Date(NOW).toISOString());
    assert.ok(Array.isArray(s.attributes.walk_windows));
});

test('res null -> null', () => {
    assert.strictEqual(computeStates(NC, null, null, NOW), null);
});

test('intensityOf', () => {
    assert.deepStrictEqual([0, 1, 4, 12].map(intensityOf), ['none', 'light', 'moderate', 'heavy']);
});

test('entityDefs', () => {
    assert.deepStrictEqual(entityDefs('en').map(d => d.key),
        ['raining', 'rain_soon', 'starts_in', 'stops_in', 'intensity', 'confidence', 'summary',
         'warning_level', 'warning_summary', 'rain_next_6h', 'rain_chance_6h']);
    for (const d of entityDefs('he')) assert.ok(/[^\x00-\x7f]/.test(d.name) && !/^[\x00-\x7f]+$/.test(d.name), d.key);
});

test('starts_in is at least 1 while not raining (rounds to 0)', () => {
    const slots = build({ 1: { frac: 0.9 } });
    slots[1].time = new Date(NOW + 20000);   // 20 s ahead, rounds to 0
    const s = run(slots);
    assert.strictEqual(s.raining, false);
    assert.strictEqual(s.starts_in, 1);
});

test('language he: summary, detail and walk windows in Hebrew; en unchanged', () => {
    // raining for 30 min, then dry
    const wet = {}; for (let i = 0; i < 6; i++) wet[i] = { frac: 1 };
    const en = run(build(wet));
    const enDefault = run(build(wet), { opts: { lang: 'en' } });
    assert.deepStrictEqual(enDefault, en);
    assert.match(en.summary, /^🌧️ Rain stops ~/);
    const he = run(build(wet), { opts: { lang: 'he' } });
    assert.match(he.summary, /^🌧️ הגשם ייפסק ~\d\d:\d\d$/);
    assert.match(he.attributes.detail, /^ואז יבש/);
    assert.ok(he.attributes.walk_windows.length > 0);
    for (const w of he.attributes.walk_windows) {
        assert.doesNotMatch(w.label + w.text, /[A-Za-z]/, 'no English left: ' + w.label + ' ' + w.text);
    }
    // numbers (states) are language-independent
    assert.deepStrictEqual([he.raining, he.stops_in, he.starts_in], [en.raining, en.stops_in, en.starts_in]);
});

test('addon slug is published on the summary attributes only when known', () => {
    assert.strictEqual(run(build(), { opts: { addon: 'a0d7b954_israeli_weather' } }).attributes.addon, 'a0d7b954_israeli_weather');
    assert.ok(!('addon' in run(build()).attributes));
});

const hours = mms => mms.map((mm, i) => ({ time: new Date(NOW + (i + 1) * 3600000).toISOString(), mm, chance: i * 10 }));
const WARN = { level: 'orange', count: 2, stale: false, place: 'Haifa', warnings: [
    { type: 'High Sea', severity: 'Orange Warning', level: 'orange', from: 'a', to: 'b', title: 't', text: 'x' },
    { type: 'Strong Winds', severity: 'Yellow Warning', level: 'yellow', from: 'a', to: 'b', title: 't', text: 'y' }] };

test('warnings: level, headline with the extra count, list in entity attributes', () => {
    const s = withNow(() => computeStates(NC, { slots: build(), radarOk: true }, null, NOW, { warnings: WARN }));
    assert.strictEqual(s.warning_level, 'orange');
    assert.strictEqual(s.warning_summary, 'Orange Warning: High Sea (+1)');
    assert.strictEqual(s.entityAttributes.warning_summary.count, 2);
    assert.strictEqual(s.entityAttributes.warning_summary.warnings[1].type, 'Strong Winds');
    assert.strictEqual(s.entityAttributes.warning_summary.source, 'Israel Meteorological Service');
});

test('warnings: none active is a normal state, unknown data is null', () => {
    const none = { level: 'none', count: 0, warnings: [], stale: false };
    const a = withNow(() => computeStates(NC, { slots: build(), radarOk: true }, null, NOW, { warnings: none }));
    assert.strictEqual(a.warning_level, 'none');
    assert.strictEqual(a.warning_summary, 'No active warnings');
    const h = withNow(() => computeStates(NC, { slots: build(), radarOk: true }, null, NOW, { warnings: none, lang: 'he' }));
    assert.strictEqual(h.warning_summary, 'אין אזהרות פעילות');
    const n = withNow(() => computeStates(NC, { slots: build(), radarOk: true }, null, NOW, {}));
    assert.strictEqual(n.warning_level, null);
    assert.strictEqual(n.warning_summary, null);
    assert.strictEqual(n.entityAttributes.warning_summary, null);
});

test('outlook: 6 h rain sum and best chance; 24 h detail stays off the summary attributes', () => {
    const ims = { place: 'Haifa', current: {}, hourly: [], outlook: hours([0.5, 0.25, 0, 1, 0, 0.1, 9]) };
    const s = withNow(() => computeStates(NC, { slots: build(), radarOk: true }, ims, NOW, {}));
    assert.strictEqual(s.rain_next_6h, 1.9);
    assert.strictEqual(s.rain_chance_6h, 50);
    assert.strictEqual(s.entityAttributes.rain_next_6h.hourly.length, 7);
    assert.strictEqual(s.entityAttributes.rain_next_6h.place, 'Haifa');
    assert.strictEqual(s.attributes.ims.outlook, undefined);
    assert.strictEqual(s.attributes.ims.place, 'Haifa');
});

test('outlook: no IMS data gives null states', () => {
    const s = withNow(() => computeStates(NC, { slots: build(), radarOk: true }, null, NOW, {}));
    assert.strictEqual(s.rain_next_6h, null);
    assert.strictEqual(s.rain_chance_6h, null);
    assert.strictEqual(s.attributes.ims, null);
});
