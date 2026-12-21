'use strict';
// The page shares nowcast.js with the HA runner. In the browser (no injected fetch) every request it makes
// must carry a timeout, or one hung request (Open-Meteo, IMS) leaves the forecast card on its placeholders.
const test = require('node:test');
const assert = require('node:assert');
const { createNowcast } = require('../ha-addon/israeli_weather/app/js/nowcast');

test('browser path: model and radar requests carry an abort signal that has not fired', async () => {
    const seen = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => { seen.push({ url: String(url), signal: init.signal }); throw new Error('offline'); };
    try {
        const NC = createNowcast({ imsBase: 'proxy-ims' });
        await NC.fetchRainSlots(32.0, 34.8);
    } finally { globalThis.fetch = realFetch; }
    assert.ok(seen.length >= 2, 'both the Open-Meteo and the radar list were requested');
    for (const s of seen) {
        assert.ok(s.signal instanceof AbortSignal, `no timeout on ${s.url}`);
        assert.strictEqual(s.signal.aborted, false);
    }
});

test('a caller-supplied signal is kept', async () => {
    const mine = new AbortController();
    let got;
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => { got = init.signal; throw new Error('offline'); };
    try { await createNowcast({ imsBase: 'proxy-ims' }).fetchRainSlots(32.0, 34.8, { signal: mine.signal }); }
    finally { globalThis.fetch = realFetch; }
    assert.strictEqual(got, mine.signal);
});

test('Node runner path (injected fetch) is left exactly as it was', async () => {
    const seen = [];
    const NC = createNowcast({ imsBase: 'https://ims.gov.il', fetch: async (url, init) => { seen.push(init); throw new Error('offline'); } });
    await NC.fetchRainSlots(32.0, 34.8);
    assert.ok(seen.length >= 2);
    for (const init of seen) assert.ok(!init || !init.signal, 'the runner adds its own timeout; nowcast.js must not');
});
