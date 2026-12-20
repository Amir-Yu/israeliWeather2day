const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createPublisher, AVAILABILITY_TOPIC, ONLINE, OFFLINE } = require('../ha-addon/israeli_weather/app/runner/publish');

function fakeClient() {
    const c = new EventEmitter();
    c.pubs = [];
    c.ended = false;
    c.publish = (topic, payload, opts = {}) => { c.pubs.push({ topic, payload, retain: !!opts.retain }); };
    c.end = () => { c.ended = true; };
    return c;
}
const STATES = {
    raining: false, rain_soon: true, starts_in: null, stops_in: 12, intensity: 'light', confidence: 80,
    summary: 'Rain in 10 min', attributes: { detail: 'x', slots: [] }
};
const KEYS = ['raining', 'rain_soon', 'starts_in', 'stops_in', 'intensity', 'confidence', 'summary'];
const WITH_IMS = {
    ...STATES, warning_level: 'orange', warning_summary: 'Orange Warning: High Sea', rain_next_6h: 1.4, rain_chance_6h: 60,
    entityAttributes: {
        warning_summary: { count: 1, warnings: [{ type: 'High Sea' }], source: 'Israel Meteorological Service' },
        rain_next_6h: { hourly: [{ time: 't', mm: 0.4, chance: 60 }], source: 'Israel Meteorological Service' }
    }
};

test('mqtt: discovery, status on connect', () => {
    const c = fakeClient();
    createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1.2.3' });
    c.emit('connect');
    const disc = c.pubs.filter(p => p.topic.startsWith('homeassistant/'));
    assert.strictEqual(disc.length, 11);
    assert.ok(disc.every(p => p.retain));
    const cfg = JSON.parse(c.pubs.find(p => p.topic === 'homeassistant/sensor/rain_radar/starts_in/config').payload);
    assert.strictEqual(cfg.unique_id, 'rain_radar_starts_in');
    assert.strictEqual(cfg.default_entity_id, 'sensor.rain_radar_starts_in');
    assert.strictEqual(cfg.object_id, undefined);
    assert.strictEqual(cfg.has_entity_name, true);
    assert.strictEqual(cfg.state_topic, 'rain_radar/starts_in/state');
    assert.strictEqual(cfg.availability_topic, 'rain_radar/status');
    assert.strictEqual(cfg.unit_of_measurement, 'min');
    assert.strictEqual(cfg.device.sw_version, '1.2.3');
    assert.deepStrictEqual(cfg.device.identifiers, ['rain_radar']);
    const b = JSON.parse(c.pubs.find(p => p.topic === 'homeassistant/binary_sensor/rain_radar/raining/config').payload);
    assert.strictEqual(b.payload_on, 'ON');
    assert.strictEqual(b.default_entity_id, 'binary_sensor.rain_radar_raining');
    const s = JSON.parse(c.pubs.find(p => p.topic === 'homeassistant/sensor/rain_radar/summary/config').payload);
    assert.strictEqual(s.json_attributes_topic, 'rain_radar/summary/attributes');
    const st = c.pubs.find(p => p.topic === AVAILABILITY_TOPIC);
    assert.deepStrictEqual([st.payload, st.retain], [ONLINE, true]);
    assert.strictEqual(OFFLINE, 'offline');
});

test('mqtt: states published retained, null as None', async () => {
    const c = fakeClient();
    const p = createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1' });
    c.emit('connect'); c.pubs.length = 0;
    await p.publish(STATES);
    const get = k => c.pubs.find(x => x.topic === `rain_radar/${k}/state`);
    assert.strictEqual(get('raining').payload, 'OFF');
    assert.strictEqual(get('rain_soon').payload, 'ON');
    assert.strictEqual(get('starts_in').payload, 'None');
    assert.strictEqual(get('stops_in').payload, '12');
    assert.strictEqual(get('summary').payload, 'Rain in 10 min');
    assert.ok(KEYS.every(k => get(k).retain));
    const a = c.pubs.find(x => x.topic === 'rain_radar/summary/attributes');
    assert.deepStrictEqual(JSON.parse(a.payload), STATES.attributes);
    assert.ok(a.retain);
});

test('mqtt: publish(null) is a no-op; reconnect re-publishes discovery and last states', async () => {
    const c = fakeClient();
    const p = createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1' });
    c.emit('connect');
    await p.publish(null);
    assert.strictEqual(c.pubs.length, 12);
    await p.publish(STATES);
    c.pubs.length = 0;
    c.emit('connect');
    assert.strictEqual(c.pubs.filter(x => x.topic.startsWith('homeassistant/')).length, 11);
    assert.ok(c.pubs.some(x => x.topic === AVAILABILITY_TOPIC && x.payload === 'online'));
    assert.ok(c.pubs.some(x => x.topic === 'rain_radar/stops_in/state' && x.payload === '12'));
});

test('mqtt: close publishes offline then ends', async () => {
    const c = fakeClient();
    const p = createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1' });
    await p.close();
    const last = c.pubs[c.pubs.length - 1];
    assert.deepStrictEqual([last.topic, last.payload, last.retain], [AVAILABILITY_TOPIC, 'offline', true]);
    assert.ok(c.ended);
});

test('rest: 11 POSTs with right urls, unknown for null, on/off', async () => {
    const calls = [];
    const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200 }; };
    const p = createPublisher({ mode: 'rest', rest: { base: 'http://sup', token: 'TOK', fetchFn }, lang: 'en', version: '1' });
    await p.publish(STATES);
    assert.strictEqual(calls.length, 11);
    const by = id => calls.find(c => c.url === `http://sup/core/api/states/${id}`);
    assert.strictEqual(by('sensor.rain_radar_starts_in') && JSON.parse(by('sensor.rain_radar_starts_in').opts.body).state, 'unknown');
    assert.strictEqual(JSON.parse(by('binary_sensor.rain_radar_raining').opts.body).state, 'off');
    assert.strictEqual(JSON.parse(by('binary_sensor.rain_radar_rain_soon').opts.body).state, 'on');
    const m = by('sensor.rain_radar_stops_in');
    assert.strictEqual(m.opts.method, 'POST');
    assert.strictEqual(m.opts.headers.Authorization, 'Bearer TOK');
    assert.strictEqual(m.opts.headers['Content-Type'], 'application/json');
    const mb = JSON.parse(m.opts.body);
    assert.strictEqual(mb.state, '12');
    assert.strictEqual(mb.attributes.friendly_name, 'Rain radar Rain stops in');
    assert.strictEqual(mb.attributes.unit_of_measurement, 'min');
    const sb = JSON.parse(by('sensor.rain_radar_summary').opts.body);
    assert.strictEqual(sb.attributes.detail, 'x');
    await p.close();
});

test('rest: default base; failures logged without token, others continue', async () => {
    const calls = [];
    const fetchFn = async (url) => { calls.push(url); return calls.length === 2 ? { ok: false, status: 401 } : { ok: true, status: 200 }; };
    const logs = [];
    const orig = console.error;
    console.error = (...a) => logs.push(a.join(' '));
    try {
        const p = createPublisher({ mode: 'rest', rest: { token: 'SECRET', fetchFn }, lang: 'en', version: '1' });
        await p.publish(STATES);
    } finally { console.error = orig; }
    assert.strictEqual(calls.length, 11);
    assert.ok(calls[0].startsWith('http://supervisor/core/api/states/'));
    assert.strictEqual(logs.length, 1);
    assert.match(logs[0], /401/);
    assert.ok(!logs.join('').includes('SECRET'));
});

test('mqtt: every discovery config has expire_after 1200', () => {
    const c = fakeClient();
    createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1' });
    c.emit('connect');
    const disc = c.pubs.filter(p => p.topic.startsWith('homeassistant/'));
    assert.strictEqual(disc.length, 11);
    for (const p of disc) assert.strictEqual(JSON.parse(p.payload).expire_after, 1200);
});

test('rest: markUnknown posts unknown for every entity', async () => {
    const calls = [];
    const fetchFn = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true }; };
    const p = createPublisher({ mode: 'rest', rest: { base: 'http://sup', token: 't', fetchFn }, lang: 'en', version: '1' });
    await p.markUnknown();
    assert.strictEqual(calls.length, 11);
    assert.ok(calls.every(c => c.body.state === 'unknown'));
});

test('mqtt: warning and outlook entities get their own attribute topics', async () => {
    const c = fakeClient();
    const p = createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1' });
    c.emit('connect');
    const cfg = k => JSON.parse(c.pubs.find(x => x.topic === `homeassistant/sensor/rain_radar/${k}/config`).payload);
    assert.strictEqual(cfg('warning_summary').json_attributes_topic, 'rain_radar/warning_summary/attributes');
    assert.strictEqual(cfg('rain_next_6h').json_attributes_topic, 'rain_radar/rain_next_6h/attributes');
    assert.strictEqual(cfg('rain_next_6h').device_class, 'precipitation');
    assert.strictEqual(cfg('rain_next_6h').unit_of_measurement, 'mm');
    assert.deepStrictEqual(cfg('warning_level').options, ['none', 'yellow', 'orange', 'red']);
    assert.strictEqual(cfg('warning_level').json_attributes_topic, undefined);
    c.pubs.length = 0;
    await p.publish(WITH_IMS);
    const state = k => c.pubs.find(x => x.topic === `rain_radar/${k}/state`).payload;
    assert.strictEqual(state('warning_level'), 'orange');
    assert.strictEqual(state('rain_next_6h'), '1.4');
    assert.strictEqual(state('rain_chance_6h'), '60');
    const a = JSON.parse(c.pubs.find(x => x.topic === 'rain_radar/warning_summary/attributes').payload);
    assert.strictEqual(a.count, 1);
    assert.strictEqual(JSON.parse(c.pubs.find(x => x.topic === 'rain_radar/rain_next_6h/attributes').payload).hourly.length, 1);
});

test('mqtt: no warnings data publishes None, with empty attributes', async () => {
    const c = fakeClient();
    const p = createPublisher({ mode: 'mqtt', mqtt: c, lang: 'en', version: '1' });
    c.emit('connect'); c.pubs.length = 0;
    await p.publish({ ...STATES, entityAttributes: { warning_summary: null, rain_next_6h: null } });
    assert.strictEqual(c.pubs.find(x => x.topic === 'rain_radar/warning_level/state').payload, 'None');
    assert.strictEqual(c.pubs.find(x => x.topic === 'rain_radar/warning_summary/attributes').payload, '{}');
});

test('rest: warning and outlook attributes are posted with their entity', async () => {
    const calls = [];
    const fetchFn = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; };
    const p = createPublisher({ mode: 'rest', rest: { base: 'http://sup', token: 't', fetchFn }, lang: 'en', version: '1' });
    await p.publish(WITH_IMS);
    const by = id => calls.find(c => c.url.endsWith('/' + id)).body;
    assert.strictEqual(by('sensor.rain_radar_warning_level').state, 'orange');
    assert.strictEqual(by('sensor.rain_radar_warning_summary').attributes.count, 1);
    assert.strictEqual(by('sensor.rain_radar_rain_next_6h').attributes.hourly.length, 1);
    assert.strictEqual(by('sensor.rain_radar_rain_next_6h').attributes.device_class, 'precipitation');
    assert.strictEqual(by('sensor.rain_radar_summary').attributes.detail, 'x');
});
