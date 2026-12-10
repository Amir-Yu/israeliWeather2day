process.env.TZ = 'Asia/Jerusalem';
// Edge cases for ha-addon/israeli_weather/app/js/nowcast.js: how it loads (browser and Node),
// its options, and the boundaries of the nowcast math and the rain text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const APP = path.join(__dirname, '..', 'ha-addon', 'israeli_weather', 'app');
const { createNowcast, parseIMSDateTime, imsRadarBounds, TUNABLES } = require(path.join(APP, 'js', 'nowcast'));
const { loadNowcast, parseSets, gridLoaderFromHttp } = require(path.join(APP, 'tools', 'nowcast-core'));

const MIN = 60000;
const G = 470;
const quiet = () => { const e = console.error; console.error = () => {}; return () => { console.error = e; }; };

async function withNow(ms, fn) {
    const real = Date.now;
    Date.now = () => ms;
    try { return await fn(); } finally { Date.now = real; }
}
// Slots from a pattern string: one char per slot, 'r' = wet, '.' = dry. 5-min slots unless dur given.
function slotsFrom(pattern, t0, dur = 5, mm = 0.5) {
    return [...pattern].map((c, i) => ({ time: new Date(t0 + i * dur * MIN), dur, mm: c === 'r' ? mm : 0, wet: c === 'r', src: 'radar' }));
}
const grid = (fill = 0) => new Float32Array(G * G).fill(fill);
const jsonResp = body => ({ ok: true, status: 200, json: async () => body });

// ── Loading ─────────────────────────────────────────────────────────────

test('browser load: defines a global createNowcast and calls the page fetch as a method', async () => {
    const calls = [];
    const ctx = vm.createContext({ console: { error() {}, log() {}, warn() {} }, calls });
    // A browser's fetch throws "Illegal invocation" unless called on window: mimic that.
    // Strict mode, so an unbound call really sees `this === undefined` (sloppy mode would substitute the global).
    vm.runInContext(`globalThis.fetch = function (url) {
        'use strict';
        if (this !== globalThis) throw new TypeError('Illegal invocation');
        calls.push(String(url));
        return Promise.resolve({ ok: false, status: 503 });
    };`, ctx);
    vm.runInContext(fs.readFileSync(path.join(APP, 'js', 'nowcast.js'), 'utf8'), ctx);
    assert.strictEqual(typeof ctx.createNowcast, 'function');
    assert.strictEqual(ctx.module, undefined);
    const NC = ctx.createNowcast();
    assert.strictEqual(await NC.fetchModelRain(32.08, 34.78), null);       // 503 → null, not a TypeError
    assert.strictEqual(await NC.fetchRadarRain(32.08, 34.78, Date.now() + 3600000), null);
    assert.match(calls[0], /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=32\.080&longitude=34\.780&/);
    assert.strictEqual(calls[1], 'proxy-ims/en/radar_satellite/1', 'page default is the server proxy');
});

test('Node load: exports the API without touching globals', () => {
    assert.strictEqual(typeof createNowcast, 'function');
    assert.strictEqual(globalThis.createNowcast, undefined);
    assert.ok(Array.isArray(TUNABLES) && TUNABLES.length > 0);
    const NC = createNowcast();
    for (const k of TUNABLES) assert.strictEqual(typeof NC[k], 'number', k);
    assert.strictEqual(NC.parseIMSDateTime, parseIMSDateTime);
    assert.deepStrictEqual(NC.imsRadarBounds, imsRadarBounds);
});

// ── Options ─────────────────────────────────────────────────────────────

test('overrides: unknown names and non-numbers are rejected', () => {
    assert.throws(() => createNowcast({ overrides: { NC_WET_FRACTION: 0.2 } }), /unknown nowcast setting "NC_WET_FRACTION".*NC_WET_FRAC/);
    assert.throws(() => createNowcast({ overrides: { NC_SIZE: 100 } }), /unknown nowcast setting "NC_SIZE"/);   // image geometry is fixed
    for (const v of [NaN, Infinity, '0.2', null]) {
        assert.throws(() => createNowcast({ overrides: { NC_WET_FRAC: v } }), /must be a finite number/, String(v));
    }
});

test('overrides change behaviour and stay with their own instance', async () => {
    const strict = createNowcast(), loose = createNowcast({ overrides: { RAIN_MIN_DRY_MIN: 15 } });
    assert.strictEqual(strict.RAIN_MIN_DRY_MIN, 30);
    assert.strictEqual(loose.RAIN_MIN_DRY_MIN, 15);
    const t0 = Date.UTC(2026, 11, 6, 8, 0);
    const s = slotsFrom('rrrr....rrrrrrrr', t0);           // 20-min lull inside the rain
    await withNow(t0, () => {
        assert.match(strict.describeRain(s).headline, /Rain until at least/, '20 min is not a break at 30');
        assert.match(loose.describeRain(s).headline, /Rain stops ~10:20/, '20 min is a break at 15');
    });
});

test('parseSets: NAME=number, with clear errors otherwise', () => {
    assert.deepStrictEqual(parseSets([]), {});
    assert.deepStrictEqual(parseSets(['NC_WET_FRAC=0.2', ' NC_BLOCK_R = -1 ', 'RAIN_SLOTS=1e2']), { NC_WET_FRAC: 0.2, NC_BLOCK_R: -1, RAIN_SLOTS: 100 });
    for (const bad of ['NC_WET_FRAC', 'NC_WET_FRAC=', '=0.2', 'nc_wet_frac=0.2']) assert.throws(() => parseSets([bad]), /expected NAME=number/, bad);
    assert.throws(() => parseSets(['NC_WET_FRAC=abc']), /must be a number/);
    assert.throws(() => loadNowcast({ imsBase: 'x', sets: ['NOPE=1'] }), /unknown nowcast setting "NOPE"/);
});

test('imsBase prefixes both the radar list and the radar images', async () => {
    const seen = [], t = Math.floor(Date.UTC(2026, 11, 6, 8, 0) / 1000);
    const fetch = async url => { seen.push(url); return jsonResp({ data: { types: { IMSRadar: [{ forecast_time: '2026-12-06 10:00:00', file_name: '/a/b.png' }] } } }); };
    const NC = createNowcast({ imsBase: 'https://ims.example', fetch, loadGrid: async url => { seen.push(url); return grid(); } });
    await withNow(t * 1000, () => NC.fetchRadarRain(32.08, 34.78, t * 1000 + 3600000));
    assert.deepStrictEqual(seen, ['https://ims.example/en/radar_satellite/1', 'https://ims.example/a/b.png']);
});

test('without a loadGrid the radar is skipped and the model is still used', async () => {
    const now = Date.UTC(2026, 11, 6, 8, 0);
    const fetch = async url => url.includes('open-meteo')
        ? jsonResp({ minutely_15: { time: [now / 1000, now / 1000 + 900], precipitation: [0, 1] } })
        : jsonResp({ data: { types: { IMSRadar: [{ forecast_time: '2026-12-06 10:00:00', file_name: '/x.png' }] } } });
    const restore = quiet();
    try {
        const res = await withNow(now, () => createNowcast({ fetch }).fetchRainSlots(32.08, 34.78));
        assert.strictEqual(res.radarOk, false);
        assert.deepStrictEqual(res.slots.map(s => s.wet), [false, true]);
    } finally { restore(); }
});

// ── IMS time ────────────────────────────────────────────────────────────

test('parseIMSDateTime: Israel time, summer time from the time-zone database', () => {
    const utc = s => Date.parse(s + 'Z') / 1000;
    assert.strictEqual(parseIMSDateTime('2026-01-15 12:00:00'), utc('2026-01-15T10:00:00'));
    assert.strictEqual(parseIMSDateTime('2026-07-15 12:00:00'), utc('2026-07-15T09:00:00'));
    // 2026: summer time from Fri 27 Mar 02:00 to Sun 25 Oct 02:00 (a month rule got these wrong)
    assert.strictEqual(parseIMSDateTime('2026-03-27 01:55:00'), utc('2026-03-26T23:55:00'));
    assert.strictEqual(parseIMSDateTime('2026-03-27 03:00:00'), utc('2026-03-27T00:00:00'));
    assert.strictEqual(parseIMSDateTime('2026-03-31 23:00:00'), utc('2026-03-31T20:00:00'));
    assert.strictEqual(parseIMSDateTime('2026-10-20 12:00:00'), utc('2026-10-20T09:00:00'));
    assert.strictEqual(parseIMSDateTime('2026-10-25 00:30:00'), utc('2026-10-24T21:30:00'));
    assert.strictEqual(parseIMSDateTime('2026-10-25 03:00:00'), utc('2026-10-25T01:00:00'));
    assert.strictEqual(parseIMSDateTime('2026-11-01 00:00:00'), utc('2026-10-31T22:00:00'));
});

// ── Pixels → grid ───────────────────────────────────────────────────────

test('ncRate: colour bands', () => {
    const { ncRate } = createNowcast();
    assert.strictEqual(ncRate(255, 0, 0), 30);       // red: very heavy
    assert.strictEqual(ncRate(255, 255, 0), 12);     // yellow: heavy
    assert.strictEqual(ncRate(0, 200, 0), 4);        // green: moderate
    assert.strictEqual(ncRate(0, 100, 255), 1);      // blue: light
});

test('ncGridFromRGBA: 2x2 max-pool, alpha threshold 128, corners map to corners', () => {
    const { ncGridFromRGBA } = createNowcast();
    const px = new Uint8Array(940 * 940 * 4);
    const set = (x, y, r, g, b, a = 255) => px.set([r, g, b, a], (y * 940 + x) * 4);
    set(0, 0, 0, 100, 255);       // light
    set(1, 1, 255, 0, 0);         // very heavy, same 2x2 cell → max wins
    set(2, 0, 255, 0, 0, 127);    // nearly transparent → ignored
    set(4, 0, 0, 200, 0, 128);    // exactly at the threshold → counts
    set(939, 939, 255, 255, 0);   // last pixel
    const g = ncGridFromRGBA(px);
    assert.strictEqual(g.length, G * G);
    assert.strictEqual(g[0], 30);
    assert.strictEqual(g[1], 0);
    assert.strictEqual(g[2], 4);
    assert.strictEqual(g[G * G - 1], 12);
    assert.strictEqual(g.reduce((n, v) => n + (v > 0), 0), 3);
});

test('ncLatLonToCell: bounds corners land on the grid edges', () => {
    const { ncLatLonToCell } = createNowcast();
    const [[s, w], [n, e]] = imsRadarBounds;
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
    let c = ncLatLonToCell(n, w); close(c.x, 0); close(c.y, 0);
    c = ncLatLonToCell(s, e); close(c.x, G); close(c.y, G);
});

// ── Forecast at a spot ──────────────────────────────────────────────────

test('ncForecast: off the image (including the far edges and NaN) gives null', () => {
    const { ncForecast, NC_NO_MOTION } = createNowcast();
    // (A frame time near "now": the neighbourhood grows with lead time, so a 1970 frame would scan ~10^13 cells.)
    const [[s, w], [n, e]] = imsRadarBounds, tNow = Math.floor(Date.now() / 1000), end = tNow * 1000 + 3600000;
    for (const [la, lo] of [[40, 20], [s, (w + e) / 2], [(s + n) / 2, e], [NaN, 35], [32, NaN]]) {
        assert.strictEqual(ncForecast(grid(), tNow, NC_NO_MOTION, la, lo, end), null, `${la},${lo}`);
    }
    assert.notStrictEqual(ncForecast(grid(), tNow, NC_NO_MOTION, n, w, end), null, 'north-west corner is on the image');
});

test('ncForecast: dry grid, wet grid, slot alignment and an end before the start', async () => {
    const { ncForecast, NC_NO_MOTION } = createNowcast();
    const tNow = Math.floor(Date.UTC(2026, 11, 6, 8, 0) / 1000);
    await withNow(tNow * 1000 + 7 * MIN, () => {                     // 7 min after the frame
        const dry = ncForecast(grid(), tNow, NC_NO_MOTION, 32.08, 34.78, tNow * 1000 + 60 * MIN);
        assert.strictEqual(dry.slots[0].time.getTime(), tNow * 1000 + 5 * MIN, 'starts at the current 5-min slot');
        assert.strictEqual(dry.slots.length, 11);
        assert.ok(dry.slots.every((x, i) => !x.wet && x.mm === 0 && x.dur === 5 && x.src === 'radar'
            && (i === 0 || x.time - dry.slots[i - 1].time === 5 * MIN)));
        assert.strictEqual(dry.speedKmh, 0);

        const wet = ncForecast(grid(4), tNow, NC_NO_MOTION, 32.08, 34.78, tNow * 1000 + 60 * MIN);
        assert.ok(wet.slots.every(x => x.wet && x.frac === 1 && Math.abs(x.mm - 4 * 5 / 60) < 1e-12));

        assert.deepStrictEqual(ncForecast(grid(4), tNow, NC_NO_MOTION, 32.08, 34.78, tNow * 1000).slots, []);
    });
});

test('ncForecast: NC_WET_FRAC decides a lone echo cell, and off-grid neighbours count as dry', async () => {
    const [[, w], [n]] = imsRadarBounds;
    const tNow = Math.floor(Date.UTC(2026, 11, 6, 8, 0) / 1000), end = tNow * 1000 + 5 * MIN;
    await withNow(tNow * 1000, () => {
        const base = createNowcast(), eager = createNowcast({ overrides: { NC_WET_FRAC: 0.04 } });
        const { x, y } = base.ncLatLonToCell(32.08, 34.78);
        const g = grid(); g[Math.round(y) * G + Math.round(x)] = 4;   // 1 of the 25 cells around the spot
        assert.strictEqual(base.ncForecast(g, tNow, base.NC_NO_MOTION, 32.08, 34.78, end).slots[0].wet, false);
        const s = eager.ncForecast(g, tNow, eager.NC_NO_MOTION, 32.08, 34.78, end).slots[0];
        assert.strictEqual(s.frac, 1 / 25);
        assert.strictEqual(s.wet, true);
        // Spot in the north-west corner of a fully wet grid: only 9 of 25 neighbours are on the image
        const corner = base.ncForecast(grid(4), tNow, base.NC_NO_MOTION, n - 1e-9, w + 1e-9, end).slots[0];
        assert.strictEqual(corner.frac, 9 / 25);
    });
});

test('ncForecast: rain moving east reaches the spot later', async () => {
    const NC = createNowcast();
    const tNow = Math.floor(Date.UTC(2026, 11, 6, 8, 0) / 1000);
    const { x } = NC.ncLatLonToCell(32.08, 34.78), x0 = Math.round(x);
    const g = grid();
    for (let yy = 0; yy < G; yy++) for (let xx = x0 - 25; xx <= x0 - 15; xx++) g[yy * G + xx] = 4;   // a band to the west
    const res = await withNow(tNow * 1000, () => NC.ncForecast(g, tNow, { vy: 0, vx: 0.5 }, 32.08, 34.78, tNow * 1000 + 60 * MIN));
    assert.strictEqual(res.slots[0].wet, false, 'not here yet');
    assert.strictEqual(res.slots[8].wet, true, 'arrives ~40 min later (0.5 cells/min × 42.5 min ≈ 21 cells)');
    assert.ok(Math.abs(res.speedKmh - 0.5 * 60 * 1.3) < 1e-9);
});

// ── Motion ──────────────────────────────────────────────────────────────

test('ncMotion: no motion without an older frame, without time between them, or without echo', () => {
    const NC = createNowcast();
    const g = grid(); g[1000] = 4;
    assert.strictEqual(NC.ncMotion(g, 900, null, 0), NC.NC_NO_MOTION);
    assert.strictEqual(NC.ncMotion(g, 900, g, 900), NC.NC_NO_MOTION, 'same time');
    assert.strictEqual(NC.ncMotion(g, 900, g, 1200), NC.NC_NO_MOTION, 'older frame is newer');
    assert.strictEqual(NC.ncMotion(grid(), 900, g, 0), NC.NC_NO_MOTION, 'nothing on the new frame');
});

test('ncMotion: unrelated speckle (poor match) gives no motion; a uniform shift is found', () => {
    const NC = createNowcast();
    let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const a = grid(), b = grid();
    for (let k = 0; k < G * G; k++) { if (rnd() < 0.05) a[k] = 4; if (rnd() < 0.05) b[k] = 4; }
    assert.strictEqual(NC.ncMotion(b, 900, a, 0), NC.NC_NO_MOTION);

    const old = grid(), now = grid();
    for (let y = 150; y < 300; y++) for (let x = 150; x < 300; x++) if (rnd() < 0.5) { old[y * G + x] = 4; now[(y - 3) * G + x + 9] = 4; }
    const m = NC.ncMotion(now, 900, old, 0);                 // 9 cells east, 3 north in 15 min
    assert.ok(Math.abs(m.vx - 0.6) < 1e-9 && Math.abs(m.vy + 0.2) < 1e-9, `${m.vy}, ${m.vx}`);
});

test('ncMotionAt: overall motion without a field; bilinear between block centres, clamped at the edges', () => {
    const { ncMotionAt, NC_BLOCK } = createNowcast();
    const overall = { vy: 1, vx: 2 };
    assert.strictEqual(ncMotionAt(overall, 10, 10), overall);
    const m = { vy: 0, vx: 0, field: { nb: 2, vy: new Float32Array([0, 0, 1, 1]), vx: new Float32Array([0, 2, 0, 2]) } };
    const at = (y, x) => ncMotionAt(m, y, x);
    assert.deepStrictEqual(at(NC_BLOCK / 2, NC_BLOCK / 2), { vy: 0, vx: 0 });
    assert.deepStrictEqual(at(NC_BLOCK * 1.5, NC_BLOCK * 1.5), { vy: 1, vx: 2 });
    assert.deepStrictEqual(at(NC_BLOCK, NC_BLOCK), { vy: 0.5, vx: 1 });
    assert.deepStrictEqual(at(-100, -100), { vy: 0, vx: 0 });
    assert.deepStrictEqual(at(1e6, 1e6), { vy: 1, vx: 2 });
});

// ── Dry runs and rain text ──────────────────────────────────────────────

test('dryRunStart: empty, all wet, exact length, too short at the end, start past the end', () => {
    const { dryRunStart } = createNowcast();
    const t0 = Date.UTC(2026, 11, 6, 8, 0);
    assert.strictEqual(dryRunStart([], 0, 30), 0);
    assert.strictEqual(dryRunStart(slotsFrom('rrrr', t0), 0, 30), 4);
    assert.strictEqual(dryRunStart(slotsFrom('rr......r', t0), 0, 30), 2, 'exactly 30 min counts');
    assert.strictEqual(dryRunStart(slotsFrom('rr.....r', t0), 0, 30), 8, '25 min does not');
    assert.strictEqual(dryRunStart(slotsFrom('rr.....', t0), 0, 30), 7, 'short dry tail does not');
    assert.strictEqual(dryRunStart(slotsFrom('r....r......', t0), 0, 30), 6, 'skips the short run, finds the long one');
    assert.strictEqual(dryRunStart(slotsFrom('r.', t0), 0, 0), 1, 'minMin 0: first dry slot');
    assert.strictEqual(dryRunStart(slotsFrom('......', t0), 9, 30), 6, 'from past the end');
});

test('describeRain: "starting soon" up to 20 min ahead, "dry until" after that', async () => {
    const { describeRain } = createNowcast();
    const t0 = Date.UTC(2026, 11, 6, 8, 0);
    await withNow(t0, () => {
        assert.match(describeRain(slotsFrom('....rrrr', t0)).headline, /^🌦️ Rain starting soon \(~10:20\)$/);
        assert.match(describeRain(slotsFrom('.....rrrr', t0)).headline, /^☀️ Dry until ~10:25$/);
        assert.match(describeRain(slotsFrom('....rrrr', t0)).detail, /^lasting until at least 10:40 · ~2\.0 mm$/);
    });
});

test('describeRain: a short lull is not a stop; drizzle under 0.1 mm; no break at all', async () => {
    const { describeRain } = createNowcast();
    const t0 = Date.UTC(2026, 11, 6, 8, 0);
    await withNow(t0, () => {
        const r = describeRain(slotsFrom('rr....rr......rr', t0));
        assert.strictEqual(r.headline, '🌧️ Rain stops ~10:40');
        assert.strictEqual(r.detail, 'then dry until ~11:10');
        const d = describeRain(slotsFrom('rrrr', t0, 5, 0.01));
        assert.strictEqual(d.headline, '🌧️ Rain until at least 10:20');
        assert.match(d.detail, /^drizzle expected/);
    });
});

test('describeRain: "tomorrow" across midnight, Hebrew wording, unknown language falls back to English', async () => {
    const { describeRain } = createNowcast();
    const t0 = Date.UTC(2026, 11, 6, 21, 30);                            // 23:30 in Israel
    const s = slotsFrom('.........rrrr', t0);                             // rain at 00:15
    await withNow(t0, () => {
        assert.strictEqual(describeRain(s).headline, '☀️ Dry until ~tomorrow 00:15');
        assert.strictEqual(describeRain(s, 'he').headline, '☀️ יבש עד מחר ~00:15');
        assert.deepStrictEqual(describeRain(s, 'fr'), describeRain(s, 'en'));
    });
});

test('listDryBreaks: none, the 5-row cap with "+N more", singular/plural, and the 1-hour row', async () => {
    const { listDryBreaks } = createNowcast();
    const t0 = Date.UTC(2026, 11, 6, 8, 0);
    await withNow(t0, () => {
        assert.deepStrictEqual(listDryBreaks(slotsFrom('rrrr', t0)), []);

        const seven = listDryBreaks(slotsFrom('r..r..r..r..r..r..r..r', t0));
        assert.strictEqual(seven.length, 7);
        assert.ok(seven.slice(0, 5).every(r => r.label === 'Break'));
        assert.deepStrictEqual(seven[5], { label: '', text: '+2 more short breaks' });
        assert.deepStrictEqual(seven[6], { label: '1-hour break', text: 'none in the next 2 h' });

        const long = listDryBreaks(slotsFrom('r..r..r..r..r..r..r............r', t0));
        assert.deepStrictEqual(long[5], { label: '', text: '+1 more short break' });
        assert.strictEqual(long[6].label, '1-hour break', 'the long break shows even past the cap');
        assert.strictEqual(long.length, 7);

        assert.strictEqual(listDryBreaks(slotsFrom('..rr', t0))[0].label, 'Dry now');
    });
});

test('findWalkWindows: none, one break that is long enough for both, and two different ones', async () => {
    const { findWalkWindows } = createNowcast();
    const t0 = Date.UTC(2026, 11, 6, 8, 0);
    await withNow(t0, () => {
        assert.deepStrictEqual(findWalkWindows(slotsFrom('rrrr', t0)), []);
        const one = findWalkWindows(slotsFrom('r' + '.'.repeat(14) + 'r', t0));
        assert.deepStrictEqual(one, [{ label: 'Next break', text: '10:05 – 11:15 (1 h 10 min)' }]);
        const two = findWalkWindows(slotsFrom('r...r' + '.'.repeat(12), t0));
        assert.deepStrictEqual(two, [
            { label: '15-min break', text: '10:05 – 10:20 (15 min)' },
            { label: '1-hour break', text: '10:25 – 11:25+ (1 h+)' },
        ]);
        assert.strictEqual(findWalkWindows(slotsFrom('r...rrr', t0))[1].text, 'none in the next 1 h');
        assert.strictEqual(findWalkWindows(slotsFrom('......', t0))[0].text.startsWith('now'), true);
    });
});

// ── Fetchers ────────────────────────────────────────────────────────────

test('fetchModelRain: errors and empty answers give null; missing values are dry; 0.1 mm is the wet line', async () => {
    const t = 1765000800;
    const NC = body => createNowcast({ fetch: async () => body });
    const restore = quiet();
    try {
        assert.strictEqual(await NC({ ok: false, status: 500 }).fetchModelRain(32, 34.8), null);
        assert.strictEqual(await NC(jsonResp({})).fetchModelRain(32, 34.8), null);
        assert.strictEqual(await NC(jsonResp({ minutely_15: { time: [], precipitation: [] } })).fetchModelRain(32, 34.8), null);
        assert.strictEqual(await createNowcast({ fetch: async () => { throw new Error('offline'); } }).fetchModelRain(32, 34.8), null);
    } finally { restore(); }
    const s = await NC(jsonResp({ minutely_15: { time: [t, t + 900, t + 1800], precipitation: [null, 0.1, 0.09] } })).fetchModelRain(32, 34.8);
    assert.deepStrictEqual(s.map(x => [x.mm, x.wet, x.dur, x.src]), [[0, false, 15, 'model'], [0.1, true, 15, 'model'], [0.09, false, 15, 'model']]);
    assert.strictEqual(s[1].time.getTime(), (t + 900) * 1000);
});

test('fetchModelRain asks for RAIN_SLOTS slots (and an override)', async () => {
    const urls = [];
    const fetch = async url => { urls.push(url); return { ok: false, status: 500 }; };
    const restore = quiet();
    try {
        await createNowcast({ fetch }).fetchModelRain(32.08, 34.78);
        await createNowcast({ fetch, overrides: { RAIN_SLOTS: 8 } }).fetchModelRain(32.08, 34.78);
    } finally { restore(); }
    assert.match(urls[0], /forecast_minutely_15=48&/);
    assert.match(urls[1], /forecast_minutely_15=8&/);
});

// Radar list with frames at the given minutes before `now` (0 = newest)
function radarSetup(minsAgo, { grids = {}, failing = [] } = {}) {
    const tNow = Math.floor(Date.UTC(2026, 11, 6, 8, 0) / 1000);
    const pad = v => String(v).padStart(2, '0');
    const items = minsAgo.map(m => {
        const d = new Date((tNow - m * 60 + 2 * 3600) * 1000);                 // IMS local (winter, +2)
        const stamp = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`;
        return { forecast_time: stamp, file_name: `/f${m}.png` };
    });
    const loads = [];
    const NC = createNowcast({
        imsBase: 'X',
        fetch: async () => jsonResp({ data: { types: { IMSRadar: items } } }),
        loadGrid: async url => {
            const m = Number(url.match(/f(\d+)\.png/)[1]);
            loads.push(m);
            if (failing.includes(m)) throw new Error('image ' + m);
            return grids[m] || grid();
        }
    });
    return { NC, tNow, loads };
}

test('fetchRadarRain: empty list and a stale radar give null; a 29-minute-old frame is still used', async () => {
    const restore = quiet();
    try {
        const empty = radarSetup([]);
        assert.strictEqual(await withNow(empty.tNow * 1000, () => empty.NC.fetchRadarRain(32.08, 34.78, empty.tNow * 1000 + 3600000)), null);
        const stale = radarSetup([0]);
        assert.strictEqual(await withNow((stale.tNow + 31 * 60) * 1000, () => stale.NC.fetchRadarRain(32.08, 34.78, (stale.tNow + 7200) * 1000)), null);
        const ok = radarSetup([0]);
        const r = await withNow((ok.tNow + 29 * 60) * 1000, () => ok.NC.fetchRadarRain(32.08, 34.78, (ok.tNow + 7200) * 1000));
        assert.ok(r && r.slots.length > 0);
        const broken = radarSetup([0, 10], { failing: [0] });
        assert.strictEqual(await withNow(broken.tNow * 1000, () => broken.NC.fetchRadarRain(32.08, 34.78, broken.tNow * 1000 + 3600000)), null, 'newest image fails');
    } finally { restore(); }
});

test('fetchRadarRain: picks the first older frame 10–25 min back that differs and loads', async () => {
    const now = grid(); now[5] = 4;
    const same = Float32Array.from(now), other = grid(); other[7] = 4;
    // 5 min: too recent · 10: identical repeat · 15: fails to load · 20: usable · 25: never reached
    const { NC, tNow, loads } = radarSetup([0, 5, 10, 15, 20, 25], { grids: { 0: now, 10: same, 20: other }, failing: [15] });
    await withNow(tNow * 1000, () => NC.fetchRadarRain(32.08, 34.78, tNow * 1000 + 3600000));
    assert.deepStrictEqual(loads, [0, 10, 15, 20]);

    const other25 = grid(); other25[9] = 4;
    const at25 = radarSetup([0, 25], { grids: { 0: now, 25: other25 } });
    await withNow(at25.tNow * 1000, () => at25.NC.fetchRadarRain(32.08, 34.78, at25.tNow * 1000 + 3600000));
    assert.deepStrictEqual(at25.loads, [0, 25], 'exactly 25 min back is still used');

    const far = radarSetup([0, 26, 30]);
    await withNow(far.tNow * 1000, () => far.NC.fetchRadarRain(32.08, 34.78, far.tNow * 1000 + 3600000));
    assert.deepStrictEqual(far.loads, [0], 'older than 25 min is never loaded');
});

test('fetchRainSlots: radar then model with no gap or overlap; null when both are down', async () => {
    const tNow = Math.floor(Date.UTC(2026, 11, 6, 8, 0) / 1000);   // = the radar frame below (10:00 Israel)
    const now = tNow * 1000 + 2 * MIN;
    const model = async () => {
        const q0 = Math.ceil(now / 900000) * 900;
        const time = Array.from({ length: 48 }, (_, i) => q0 + i * 900);
        return jsonResp({ minutely_15: { time, precipitation: time.map(() => 0) } });
    };
    const both = createNowcast({
        imsBase: 'X', loadGrid: async () => grid(),
        fetch: async url => String(url).includes('open-meteo') ? model() : jsonResp({ data: { types: { IMSRadar: [{ forecast_time: '2026-12-06 10:00:00', file_name: '/a.png' }] } } })
    });
    const res = await withNow(now, () => both.fetchRainSlots(32.08, 34.78));
    assert.strictEqual(res.radarOk, true);
    const radar = res.slots.filter(s => s.src === 'radar'), mdl = res.slots.filter(s => s.src === 'model');
    assert.ok(radar.length >= 12 && mdl.length > 0);
    const handover = Math.ceil((now + 60 * MIN) / (15 * MIN)) * 15 * MIN;
    assert.strictEqual(mdl[0].time.getTime(), handover, 'model starts on the first quarter hour ≥ 60 min ahead');
    for (let i = 1; i < res.slots.length; i++) {
        const prev = res.slots[i - 1];
        assert.strictEqual(res.slots[i].time.getTime(), prev.time.getTime() + prev.dur * MIN, `slot ${i} follows on`);
    }

    const restore = quiet();
    try {
        const down = createNowcast({ fetch: async () => { throw new Error('offline'); }, loadGrid: async () => grid() });
        assert.strictEqual(await down.fetchRainSlots(32.08, 34.78), null);
    } finally { restore(); }
});

// ── Node grid loader ────────────────────────────────────────────────────

function png(w, h) {                       // tiny RGBA PNG (decodePNG ignores CRCs)
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc(h * (w * 4 + 1));
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('gridLoaderFromHttp: HTTP errors and wrong sizes reject and are retried, the cache keeps 12', async () => {
    let calls = 0, status = 500;
    const load = gridLoaderFromHttp(async () => { calls++; return status === 200 ? { ok: true, arrayBuffer: async () => png(940, 940) } : { ok: false, status }; });
    await assert.rejects(load('u1'), /radar image HTTP 500: u1/);
    status = 200;
    assert.strictEqual((await load('u1')).length, G * G, 'a failure is not cached');
    assert.strictEqual(calls, 2);

    const small = gridLoaderFromHttp(async () => ({ ok: true, arrayBuffer: async () => png(10, 10) }));
    await assert.rejects(small('s'), /unexpected radar image size 10x10/);

    calls = 0;
    const lru = gridLoaderFromHttp(async () => { calls++; return { ok: true, arrayBuffer: async () => png(940, 940) }; });
    for (let i = 0; i < 13; i++) await lru('k' + i);          // k0 drops out
    await lru('k12'); assert.strictEqual(calls, 13, 'recent one cached');
    await lru('k0'); assert.strictEqual(calls, 14, 'oldest one evicted');
});
