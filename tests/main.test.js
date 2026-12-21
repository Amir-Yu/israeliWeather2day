process.env.TZ = 'Asia/Jerusalem';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadNowcast } = require('../ha-addon/israeli_weather/app/tools/nowcast-core');
const ims = require('../ha-addon/israeli_weather/app/runner/ims');
const { runOnce, resolveHome } = require('../ha-addon/israeli_weather/app/runner/main');

const FIX = path.join(__dirname, 'fixtures');
const IMS = 'https://ims.gov.il';
const listing = JSON.parse(fs.readFileSync(path.join(FIX, 'radar', 'radar_satellite.json'), 'utf8'));
const locations = require('./fixtures/ims/locations_info.json');
const forecast = require('./fixtures/ims/forecast_data_1.json');
const frames = listing.data.types.IMSRadar;
const png = f => fs.readFileSync(path.join(FIX, 'radar', path.basename(f)));

function mkFetch({ radarListFails = false, imsFails = false, alerts = null } = {}) {
    return async url => {
        url = String(url);
        if (alerts && url === IMS + '/en/ims_alerts') return { ok: true, json: async () => alerts };
        if (url === IMS + '/en/radar_satellite/1') {
            if (radarListFails) throw new Error('radar down');
            return { ok: true, json: async () => listing };
        }
        if (url.startsWith(IMS + '/en/locations_info') || url.startsWith(IMS + '/en/forecast_data')) {
            if (imsFails) throw new Error('ims down');
            return { ok: true, json: async () => url.includes('locations_info') ? locations : forecast };
        }
        if (url.startsWith(IMS + '/')) return { ok: true, arrayBuffer: async () => png(url) };
        if (url.startsWith('https://api.open-meteo.com/')) {
            const t0 = Math.ceil(Date.now() / 900000) * 900;
            const time = Array.from({ length: 48 }, (_, i) => t0 + i * 900);
            return { ok: true, json: async () => ({ minutely_15: { time, precipitation: time.map(() => 0) } }) };
        }
        throw new Error('unexpected fetch ' + url);
    };
}

function setup(fetchFn) {
    ims._resetCache();
    const NC = loadNowcast({ imsBase: IMS, fetchFn });
    const newest = NC.parseIMSDateTime(frames[frames.length - 1].forecast_time);
    const published = [];
    const publisher = { publish: async s => { published.push(s); }, close: async () => {} };
    return { NC, nowMs: (newest + 3 * 60) * 1000, published, publisher };
}

async function run(extra, fetchOpts, home = { lat: 32.08, lon: 34.78 }) {
    const fetchFn = mkFetch(fetchOpts);
    const { NC, nowMs, published, publisher } = setup(fetchFn);
    const realNow = Date.now, realFetch = globalThis.fetch;
    Date.now = () => nowMs;
    // Everything must go through the injected fetch: the global one fails the test if called.
    let globalCalls = 0;
    globalThis.fetch = async url => { globalCalls++; throw new Error('global fetch used: ' + url); };
    const lines = [], realLog = console.log;
    console.log = l => lines.push(l);
    try {
        const r = await runOnce({ NC, fetchFn, home, publisher, opts: {}, nowMs, ...extra });
        assert.strictEqual(globalCalls, 0, 'global fetch never called');
        return { r, published, lines };
    } finally { Date.now = realNow; console.log = realLog; globalThis.fetch = realFetch; }
}

test('radar list failure still publishes model only', async () => {
    const { r, published, lines } = await run({}, { radarListFails: true });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(published.length, 1);
    assert.strictEqual(published[0].attributes.source, 'model only');
    assert.match(lines[0], /^rain: model only starts_in=- conf=-$/);
});

test('home outside radar coverage gives model only', async () => {
    const { r, published } = await run({}, {}, { lat: 40.0, lon: 20.0 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(published[0].attributes.source, 'model only');
});

test('normal run uses radar and IMS', async () => {
    const { r, published } = await run({}, {});
    assert.strictEqual(r.source, 'radar+model');
    assert.ok(published[0].attributes.ims);
});

test('IMS failure still publishes with ims null', async () => {
    const { r, published } = await run({}, { imsFails: true });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(published[0].attributes.ims, null);
});

test('everything fails: ok false, nothing published', async () => {
    const offline = async () => { throw new Error('offline'); };
    const { NC, nowMs, published, publisher } = setup(offline);
    const lines = [], realLog = console.log, realErr = console.error;
    console.log = l => lines.push(l);
    console.error = () => {};             // the nowcast logs its own fetch failures
    try {
        const r = await runOnce({ NC, fetchFn: offline, home: { lat: 32.08, lon: 34.78 }, publisher, opts: {}, nowMs });
        assert.strictEqual(r.ok, false);
    } finally { console.log = realLog; console.error = realErr; }
    assert.strictEqual(published.length, 0);
    assert.strictEqual(lines[0], 'rain: no data starts_in=- conf=-');
});

test('resolveHome prefers options over supervisor', async () => {
    let called = false;
    const supervisor = async () => { called = true; return { latitude: 1, longitude: 2 }; };
    const h = await resolveHome({ options: { home_lat: 32.1, home_lon: 34.8 }, supervisor });
    assert.deepStrictEqual(h, { lat: 32.1, lon: 34.8 });
    assert.strictEqual(called, false);
});

test('resolveHome falls back to supervisor config', async () => {
    const supervisor = async () => ({ latitude: 31.5, longitude: 35.1 });
    assert.deepStrictEqual(await resolveHome({ options: {}, supervisor }), { lat: 31.5, lon: 35.1 });
});

test('nextFireMs lands on minute = 1 mod 5, second 30, strictly later', () => {
    const { nextFireMs } = require('../ha-addon/israeli_weather/app/runner/main');
    const t = new Date(2026, 11, 6, 20, 26, 30).getTime();
    const n = new Date(nextFireMs(t));
    assert.deepStrictEqual([n.getMinutes(), n.getSeconds()], [31, 30]);
    const m = new Date(nextFireMs(new Date(2026, 11, 6, 20, 24, 0).getTime()));
    assert.deepStrictEqual([m.getMinutes(), m.getSeconds()], [26, 30]);
});

test('options.json home_lat/home_lon counts as an override without a token', () => {
    const os = require('os');
    const { hasHomeOverride, readOptions } = require('../ha-addon/israeli_weather/app/runner/main');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'opt-')), 'options.json');
    fs.writeFileSync(f, JSON.stringify({ home_lat: 32.08, home_lon: 34.78 }));
    const prev = process.env.OPTIONS_FILE;
    process.env.OPTIONS_FILE = f;
    try {
        const options = readOptions();
        assert.strictEqual(hasHomeOverride(options, {}), true);
        assert.deepStrictEqual(resolveHome({ options, supervisor: null }) instanceof Promise, true);
    } finally { prev === undefined ? delete process.env.OPTIONS_FILE : process.env.OPTIONS_FILE = prev; }
    assert.strictEqual(hasHomeOverride({}, {}), false);
    assert.strictEqual(hasHomeOverride({ home_lat: 1 }, {}), false);
});

test('failure tracker marks unknown once after 3 failed rounds, re-arms on success', async () => {
    const { createFailureTracker } = require('../ha-addon/israeli_weather/app/runner/main');
    let n = 0;
    const track = createFailureTracker({ markUnknown: async () => { n++; } }, 3);
    await track(false); await track(false);
    assert.strictEqual(n, 0);
    await track(false);
    assert.strictEqual(n, 1);
    await track(false); await track(false);
    assert.strictEqual(n, 1, 'only once');
    await track(true);
    await track(false); await track(false); await track(false);
    assert.strictEqual(n, 2);
});

test('add-on slug: Supervisor first, hostname fallback', async () => {
    const { slugFromHostname, resolveAddonSlug } = require('../ha-addon/israeli_weather/app/runner/main');
    assert.strictEqual(slugFromHostname('a0d7b954-israeli-weather'), 'a0d7b954_israeli_weather');
    assert.strictEqual(slugFromHostname('local-israeli-weather'), 'local_israeli_weather');
    assert.strictEqual(slugFromHostname('MacBook.local'), null);
    assert.strictEqual(slugFromHostname(undefined), null);
    assert.strictEqual(await resolveAddonSlug({ supervisor: async () => ({ data: { slug: 'abc_israeli_weather' } }), hostname: 'x-y' }), 'abc_israeli_weather');
    assert.strictEqual(await resolveAddonSlug({ supervisor: async () => { throw new Error('403'); }, hostname: 'a0d7b954-israeli-weather' }), 'a0d7b954_israeli_weather');
    assert.strictEqual(await resolveAddonSlug({ supervisor: null, hostname: 'nohyphen' }), null);
});

test('IMS warnings and rain outlook reach the published states', async () => {
    const alerts = { data: { alerts: [{ warning_type_id: '3', severity_id: '4', valid_from: '2000-01-01 00:00:00', valid_to: '2100-01-01 00:00:00',
        full_en: 'Orange Warning', full_he: 'x', text: 'Rough sea', regions: ['55'] }],
        warnings_metadata: { ims_warning_type: { 3: { name: 'High Sea' } }, warning_severity: { 4: { severity_name: 'Orange Warning' } }, parent_regions: {} } } };
    const { published } = await run({}, { alerts });   // default home is Tel Aviv: sea region 55
    assert.strictEqual(published[0].warning_level, 'orange');
    assert.strictEqual(published[0].warning_summary, 'Orange Warning: High Sea');
    assert.ok(published[0].entityAttributes.rain_next_6h.hourly.length > 0);
    assert.strictEqual(typeof published[0].rain_next_6h, 'number');
});

test('IMS warnings unreachable: rain states still publish, warning states are null', async () => {
    const { r, published } = await run({}, {});
    assert.strictEqual(r.ok, true);
    assert.strictEqual(published[0].warning_level, null);
    assert.strictEqual(published[0].warning_summary, null);
});
