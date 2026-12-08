process.env.TZ = 'Asia/Jerusalem';
const test = require('node:test');
const assert = require('node:assert');
const ims = require('../ha-addon/israeli_weather/app/runner/ims');
const locations = require('./fixtures/ims/locations_info.json');
const forecast = require('./fixtures/ims/forecast_data_1.json');

const NOW = new Date(2026, 11, 6, 20, 24).getTime();
const BASE = 'https://ims.gov.il';

function mkFetch(calls) {
    return async (url, opts) => {
        calls.push({ url, opts });
        const body = url.includes('/locations_info') ? locations : forecast;
        return { ok: true, status: 200, json: async () => body };
    };
}

test('nearestTown finds Jerusalem for its own coordinates', () => {
    const t = ims.nearestTown(locations.data, 31.7780, 35.2000);
    assert.strictEqual(t.id, 1);
    assert.strictEqual(t.name, 'Jerusalem');
});

test('nearestTown skips parks', () => {
    const locs = {
        a: { lid: '1', name: 'Park', lat: '32.0', lon: '35.0', is_park: '1' },
        b: { lid: '2', name: 'Town', lat: '33.0', lon: '35.0', is_park: '0' },
    };
    assert.strictEqual(ims.nearestTown(locs, 32.0, 35.0).id, 2);
});

test('imsSnapshot builds current + at most 6 next hours', () => {
    const s = ims.imsSnapshot(forecast.data, NOW);
    assert.strictEqual(typeof s.current.temp, 'number');
    assert.strictEqual(s.current.temp, 9);
    assert.strictEqual(s.current.humidity, 94);
    assert.strictEqual(s.current.wind, 23);
    assert.strictEqual(s.current.gust, 39);
    assert.strictEqual(s.current.uv, 3);
    assert.strictEqual(s.current.code, '1140');
    assert.ok(s.hourly.length > 0 && s.hourly.length <= 6);
    assert.strictEqual(s.hourly[0].time, new Date(2026, 11, 6, 21).toISOString());
    assert.strictEqual(typeof s.hourly[0].temp, 'number');
});

test('imsSnapshot returns null without data', () => {
    assert.strictEqual(ims.imsSnapshot(null, NOW), null);
    assert.strictEqual(ims.imsSnapshot({}, NOW), null);
});

test('fetchIms returns null when fetch throws', async () => {
    ims._resetCache();
    const r = await ims.fetchIms(31.78, 35.2, { fetchFn: async () => { throw new Error('boom'); }, imsBase: BASE, nowMs: NOW });
    assert.strictEqual(r, null);
});

test('fetchIms returns snapshot with place and caches forecast 30 min', async () => {
    ims._resetCache();
    const calls = [];
    const opts = { fetchFn: mkFetch(calls), imsBase: BASE, nowMs: NOW };
    const r = await ims.fetchIms(31.78, 35.2, opts);
    assert.strictEqual(r.place, 'Jerusalem');
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].url, BASE + '/en/locations_info');
    assert.strictEqual(calls[1].url, BASE + '/en/forecast_data/1');
    assert.match(calls[0].opts.headers['User-Agent'], /Mozilla/);
    assert.strictEqual(calls[0].opts.headers.Referer, BASE + '/');
    await ims.fetchIms(31.78, 35.2, { ...opts, nowMs: NOW + 29 * 60000 });
    assert.strictEqual(calls.length, 2);
    await ims.fetchIms(31.78, 35.2, { ...opts, nowMs: NOW + 31 * 60000 });
    assert.strictEqual(calls.length, 3);
});

test('fetchIms does not cache an empty locations list', async () => {
    ims._resetCache();
    const calls = [];
    let empty = true;
    const fetchFn = async (url, o) => {
        calls.push(url);
        if (url.includes('/locations_info')) return { ok: true, status: 200, json: async () => (empty ? { data: {} } : locations) };
        return { ok: true, status: 200, json: async () => forecast };
    };
    const opts = { fetchFn, imsBase: BASE, nowMs: NOW };
    assert.strictEqual(await ims.fetchIms(31.78, 35.2, opts), null);
    assert.strictEqual(calls.length, 1);
    empty = false;
    const r = await ims.fetchIms(31.78, 35.2, { ...opts, nowMs: NOW + 60000 });
    assert.strictEqual(calls.filter(u => u.includes('/locations_info')).length, 2, 'locations refetched');
    assert.strictEqual(r.place, 'Jerusalem');
});

test('fetchIms does not cache an empty forecast', async () => {
    ims._resetCache();
    const calls = [];
    let empty = true;
    const fetchFn = async url => {
        calls.push(url);
        if (url.includes('/locations_info')) return { ok: true, status: 200, json: async () => locations };
        return { ok: true, status: 200, json: async () => (empty ? { data: {} } : forecast) };
    };
    const opts = { fetchFn, imsBase: BASE, nowMs: NOW };
    assert.strictEqual(await ims.fetchIms(31.78, 35.2, opts), null);
    empty = false;
    const r = await ims.fetchIms(31.78, 35.2, { ...opts, nowMs: NOW + 60000 });
    assert.strictEqual(calls.filter(u => u.includes('/forecast_data')).length, 2, 'forecast refetched');
    assert.strictEqual(r.place, 'Jerusalem');
});

test('fetchIms lang he: Hebrew place names, location cache kept per language', async () => {
    ims._resetCache();
    const heLocations = { data: Object.fromEntries(Object.entries(locations.data).map(([k, l]) => [k, { ...l, name: l.lid === '1' ? 'ירושלים' : l.name }])) };
    const calls = [];
    const fetchFn = async url => {
        calls.push(url);
        const body = url.includes('/he/locations_info') ? heLocations : url.includes('/locations_info') ? locations : forecast;
        return { ok: true, status: 200, json: async () => body };
    };
    const he = await ims.fetchIms(31.78, 35.2, { fetchFn, imsBase: BASE, nowMs: NOW, lang: 'he' });
    assert.strictEqual(he.place, 'ירושלים');
    assert.ok(calls.includes(BASE + '/he/locations_info'));
    assert.ok(calls.some(u => u.endsWith('/en/forecast_data/1')), 'forecast data stays /en/ (codes are language-free)');
    const en = await ims.fetchIms(31.78, 35.2, { fetchFn, imsBase: BASE, nowMs: NOW + 60000 });
    assert.strictEqual(en.place, 'Jerusalem', 'switching back to en does not serve cached Hebrew names');
});
