process.env.TZ = 'Asia/Jerusalem';
const test = require('node:test');
const assert = require('node:assert');
const ims = require('../ha-addon/israeli_weather/app/runner/ims');
const locations = require('./fixtures/ims/locations_info.json');
const forecast = require('./fixtures/ims/forecast_data_1.json');

const BASE = 'https://ims.gov.il';
const NOW = new Date(2026, 11, 14, 12, 0).getTime();

// Hand-made alerts response in the shape of IMS /en/ims_alerts (not copied from IMS).
const alert = (o = {}) => ({
    wid: '1', warning_type_id: '3', severity_id: '4', valid_from: '2026-12-14 10:00:00', valid_to: '2026-12-14 22:00:00',
    full_en: 'Orange Warning of HIGH SEA', full_he: 'אזהרה כתומה', text: 'Rough sea', regions: ['54', '55', '56'], ...o
});
const meta = {
    ims_warning_type: { 3: { name: 'High Sea' }, 5: { name: 'Flash Floods' } },
    warning_severity: { 2: { severity_name: 'Yellow Early Warning' }, 4: { severity_name: 'Orange Warning' }, 7: { severity_name: 'Red Warning' }, 0: { severity_name: 'Green' } },
    regions: { 'r-118': { name: 'Judea Mountains' } },
    parent_regions: { 'r-3': { child_reglist: { 1: 101, 2: 103, 3: 118 } }, 'r-1': { child_reglist: { 1: 118, 2: 54, 3: 55 } } }
};
const response = alerts => ({ data: { alerts, warnings_metadata: meta } });
const jerusalem = { rid: '118', seaRid: null };
const haifa = { rid: '92', seaRid: '55' };

test('activeWarnings: sea warning matches a coastal town through seaRid, not an inland one', () => {
    const r = response([alert()]);
    assert.strictEqual(ims.activeWarnings(r, jerusalem, NOW).count, 0);
    const w = ims.activeWarnings(r, haifa, NOW);
    assert.strictEqual(w.count, 1);
    assert.strictEqual(w.level, 'orange');
    assert.strictEqual(w.warnings[0].type, 'High Sea');
    assert.strictEqual(w.warnings[0].severity, 'Orange Warning');
    assert.strictEqual(w.warnings[0].text, 'Rough sea');
    assert.strictEqual(w.warnings[0].title, 'Orange Warning of HIGH SEA');
});

test('activeWarnings: a parent region (Center, All of Israel) covers its children', () => {
    const r = response([alert({ regions: ['3'], severity_id: '7', warning_type_id: '5' })]);
    const w = ims.activeWarnings(r, jerusalem, NOW);
    assert.strictEqual(w.level, 'red');
    assert.strictEqual(ims.activeWarnings(response([alert({ regions: ['1'] })]), jerusalem, NOW).count, 1);
    assert.strictEqual(ims.activeWarnings(r, { rid: '92', seaRid: null }, NOW).count, 0);
});

test('activeWarnings: only warnings valid now, worst level wins, green ignored', () => {
    const r = response([
        alert({ regions: ['118'], severity_id: '2' }),
        alert({ regions: ['118'], severity_id: '7', valid_from: '2026-12-14 18:00:00' }),   // not started
        alert({ regions: ['118'], severity_id: '4', valid_to: '2026-12-14 11:00:00' }),     // over
        alert({ regions: ['118'], severity_id: '0' })
    ]);
    const w = ims.activeWarnings(r, jerusalem, NOW);
    assert.strictEqual(w.count, 1);
    assert.strictEqual(w.level, 'yellow');
});

test('activeWarnings: nothing active', () => {
    const w = ims.activeWarnings(response([]), jerusalem, NOW);
    assert.deepStrictEqual({ level: w.level, count: w.count, warnings: w.warnings }, { level: 'none', count: 0, warnings: [] });
});

test('fetchWarnings: nearest town from the shared locations cache, 10 min cache, stale on failure', async () => {
    ims._resetCache();
    const calls = [];
    let down = false;
    const fetchFn = async url => {
        calls.push(url);
        if (url.includes('/locations_info')) return { ok: true, status: 200, json: async () => locations };
        if (down) throw new Error('down');
        return { ok: true, status: 200, json: async () => response([alert({ regions: ['118'] })]) };
    };
    const opts = { fetchFn, imsBase: BASE, nowMs: NOW };
    const w = await ims.fetchWarnings(31.78, 35.2, opts);
    assert.strictEqual(w.count, 1);
    assert.strictEqual(w.stale, false);
    assert.ok(calls.includes(BASE + '/en/ims_alerts'));
    const n = calls.length;
    await ims.fetchWarnings(31.78, 35.2, { ...opts, nowMs: NOW + 9 * 60000 });
    assert.strictEqual(calls.length, n, 'cached');
    down = true;
    const s = await ims.fetchWarnings(31.78, 35.2, { ...opts, nowMs: NOW + 20 * 60000 });
    assert.strictEqual(s.count, 1);
    assert.strictEqual(s.stale, true);
    const gone = await ims.fetchWarnings(31.78, 35.2, { ...opts, nowMs: NOW + 4 * 3600000 });
    assert.strictEqual(gone, null, 'too old to trust');
});

test('fetchWarnings: null when IMS was never reachable', async () => {
    ims._resetCache();
    const r = await ims.fetchWarnings(31.78, 35.2, { fetchFn: async () => { throw new Error('x'); }, imsBase: BASE, nowMs: NOW });
    assert.strictEqual(r, null);
});

test('fetchWarnings lang he asks /he/ims_alerts and uses Hebrew titles', async () => {
    ims._resetCache();
    const urls = [];
    const fetchFn = async url => {
        urls.push(url);
        if (url.includes('/locations_info')) return { ok: true, status: 200, json: async () => locations };
        return { ok: true, status: 200, json: async () => response([alert({ regions: ['118'] })]) };
    };
    const w = await ims.fetchWarnings(31.78, 35.2, { fetchFn, imsBase: BASE, nowMs: NOW, lang: 'he' });
    assert.ok(urls.includes(BASE + '/he/ims_alerts'));
    assert.strictEqual(w.warnings[0].title, 'אזהרה כתומה');
});

test('rainOutlook: next 24 hours of mm and chance from the IMS hourly forecast', () => {
    const o = ims.rainOutlook(forecast.data, new Date(2026, 11, 6, 20, 24).getTime());
    assert.ok(o.length > 0 && o.length <= 24);
    assert.strictEqual(o[0].time, new Date(2026, 11, 6, 21).toISOString());
    assert.strictEqual(typeof o[0].mm, 'number');
    assert.strictEqual(typeof o[0].chance, 'number');
});

test('rainOutlook: null without data', () => {
    assert.strictEqual(ims.rainOutlook(null, NOW), null);
    assert.strictEqual(ims.rainOutlook({}, NOW), null);
});

test('fetchIms attaches the outlook to the snapshot', async () => {
    ims._resetCache();
    const fetchFn = async url => ({ ok: true, status: 200, json: async () => (url.includes('/locations_info') ? locations : forecast) });
    const r = await ims.fetchIms(31.78, 35.2, { fetchFn, imsBase: BASE, nowMs: new Date(2026, 11, 6, 20, 24).getTime() });
    assert.ok(Array.isArray(r.outlook) && r.outlook.length > 6);
});
