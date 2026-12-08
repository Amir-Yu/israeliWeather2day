const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decodePNG, loadNowcast, gridLoaderFromHttp } = require('../ha-addon/israeli_weather/app/tools/nowcast-core');

const FIX = path.join(__dirname, 'fixtures', 'radar');
const IMS = 'https://ims.example';
const listing = JSON.parse(fs.readFileSync(path.join(FIX, 'radar_satellite.json'), 'utf8'));
const frames = listing.data.types.IMSRadar;
const png = file => fs.readFileSync(path.join(FIX, path.basename(file)));

test('decodePNG decodes a radar frame to 940x940 RGBA', () => {
    const p = decodePNG(png(frames[0].file_name));
    assert.strictEqual(p.w, 940);
    assert.strictEqual(p.h, 940);
    assert.strictEqual(p.data.length, 940 * 940 * 4);
});

test('loadNowcast exposes the NC interface', () => {
    const NC = loadNowcast({ imsBase: IMS });
    for (const k of ['fetchRainSlots', 'describeRain', 'findWalkWindows', 'dryRunStart', 'ncForecast', 'ncMotion', 'ncGridFromRGBA', 'parseIMSDateTime'])
        assert.strictEqual(typeof NC[k], 'function', k);
    for (const k of ['RAIN_MIN_DRY_MIN', 'NC_WET_FRAC', 'RAIN_BAR_MINUTES'])
        assert.strictEqual(typeof NC[k], 'number', k);
    assert.ok(NC.NC_NO_MOTION);
});

test('fetchRainSlots builds radar slots from stubbed IMS + Open-Meteo', async () => {
    const NC = loadNowcast({ imsBase: IMS });
    const newest = NC.parseIMSDateTime(frames[frames.length - 1].forecast_time);
    const realFetch = globalThis.fetch, realNow = Date.now;
    const urls = [];
    globalThis.fetch = async url => {
        urls.push(String(url));
        if (url === IMS + '/en/radar_satellite/1') return { ok: true, json: async () => listing };
        if (String(url).startsWith(IMS + '/')) return { ok: true, arrayBuffer: async () => png(url) };
        if (String(url).startsWith('https://api.open-meteo.com/')) {
            const t0 = Math.ceil(Date.now() / 900000) * 900;
            const time = Array.from({ length: 48 }, (_, i) => t0 + i * 900);
            return { ok: true, json: async () => ({ minutely_15: { time, precipitation: time.map(() => 0) } }) };
        }
        throw new Error('unexpected fetch ' + url);
    };
    Date.now = () => (newest + 3 * 60) * 1000;
    try {
        const res = await NC.fetchRainSlots(32.08, 34.78);
        assert.ok(res);
        assert.strictEqual(res.radarOk, true);
        assert.strictEqual(res.slots[0].src, 'radar');
        assert.strictEqual(res.slots[0].dur, 5);
        assert.ok(urls.some(u => u.startsWith(IMS + '/') && u.endsWith('.png')), 'radar PNGs fetched via imsBase');
    } finally { globalThis.fetch = realFetch; Date.now = realNow; }
});

test('radar slots carry frac', async () => {
    const NC = loadNowcast({ imsBase: IMS });
    const newest = NC.parseIMSDateTime(frames[frames.length - 1].forecast_time);
    const realFetch = globalThis.fetch, realNow = Date.now;
    globalThis.fetch = async url => {
        if (url === IMS + '/en/radar_satellite/1') return { ok: true, json: async () => listing };
        if (String(url).startsWith(IMS + '/')) return { ok: true, arrayBuffer: async () => png(url) };
        if (String(url).startsWith('https://api.open-meteo.com/')) {
            const t0 = Math.ceil(Date.now() / 900000) * 900;
            const time = Array.from({ length: 48 }, (_, i) => t0 + i * 900);
            return { ok: true, json: async () => ({ minutely_15: { time, precipitation: time.map(() => 0) } }) };
        }
        throw new Error('unexpected fetch ' + url);
    };
    Date.now = () => (newest + 3 * 60) * 1000;
    try {
        const res = await NC.fetchRainSlots(32.08, 34.78);
        const radar = res.slots.filter(s => s.src === 'radar');
        assert.ok(radar.length > 0, 'fixture run produces radar slots');
        for (const s of radar) {
            assert.strictEqual(typeof s.frac, 'number');
            assert.ok(s.frac >= 0 && s.frac <= 1, 'frac in [0,1]: ' + s.frac);
            assert.strictEqual(s.wet, s.frac >= NC.NC_WET_FRAC);
        }
    } finally { globalThis.fetch = realFetch; Date.now = realNow; }
});

test('gridLoaderFromHttp caches by url and decodes to a grid', async () => {
    let calls = 0;
    const load = gridLoaderFromHttp(async () => { calls++; return { ok: true, arrayBuffer: async () => png(frames[0].file_name) }; });
    const a = await load(IMS + '/x.png'), b = await load(IMS + '/x.png');
    assert.strictEqual(calls, 1);
    assert.strictEqual(a, b);
    assert.strictEqual(a.length, 470 * 470);
});

test('a missing marker in app.js throws a clear error', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-')), 'app.js');
    fs.writeFileSync(f, 'const nothing = 1;\n');
    assert.throws(() => loadNowcast({ appJs: f, imsBase: IMS }), /app\.js changed: can't find/);
});

test('ncMotion gives each area its own motion (one area moves east, another south)', () => {
    const NC = loadNowcast({ imsBase: IMS });
    const n = 470, old = new Float32Array(n * n), now = new Float32Array(n * n);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // Textured (speckled) rain areas, so a shift has a single best match
    const area = (y0, x0, dy, dx) => {
        for (let y = y0; y < y0 + 96; y++) for (let x = x0; x < x0 + 96; x++) {
            if (rnd() < 0.5) { old[y * n + x] = 4; now[(y + dy) * n + x + dx] = 4; }
        }
    };
    area(60, 60, 0, 6);        // north-west area: 6 cells east in 15 min
    area(300, 300, 6, 0);      // south-east area: 6 cells south in 15 min
    const m = NC.ncMotion(now, 900, old, 0);
    assert.ok(m.field, 'per-area field');
    const at = (y, x) => { const k = Math.floor(y / 24) * m.field.nb + Math.floor(x / 24); return [m.field.vy[k], m.field.vx[k]]; };
    const [ay, ax] = at(108, 112), [by, bx] = at(348, 348);
    assert.ok(Math.abs(ay) < 0.05 && Math.abs(ax - 0.4) < 0.05, `NW area moves east: ${ay}, ${ax}`);
    assert.ok(Math.abs(by - 0.4) < 0.05 && Math.abs(bx) < 0.05, `SE area moves south: ${by}, ${bx}`);
});

test('ncMotion without an older frame is NC_NO_MOTION', () => {
    const NC = loadNowcast({ imsBase: IMS });
    const g = new Float32Array(470 * 470); g[1000] = 4;
    assert.strictEqual(NC.ncMotion(g, 900, null, 0), NC.NC_NO_MOTION);
});
