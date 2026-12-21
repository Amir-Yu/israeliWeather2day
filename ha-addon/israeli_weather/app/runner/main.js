'use strict';
// Rain-radar runner: every 5 min compute the nowcast for HA's Home and publish the entities.

const fs = require('fs');
const crypto = require('crypto');
const { loadNowcast } = require('../tools/nowcast-core');
const { computeStates } = require('./entities');
const { fetchIms, fetchWarnings } = require('./ims');
const { createPublisher, AVAILABILITY_TOPIC, OFFLINE } = require('./publish');

const IMS_BASE = 'https://ims.gov.il';
const SUPERVISOR = 'http://supervisor';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

const fmt = v => (v === null || v === undefined ? '-' : v);

// One round. NC carries its own fetch (see loadNowcast in main); fetchFn is used for the IMS forecast.
async function runOnce({ NC, fetchFn = globalThis.fetch, home, publisher, opts = {}, nowMs = Date.now() }) {
    const log = opts.dryRun ? console.error : console.log;   // keep stdout pure JSON in dry-run
    let res = null;
    try { res = await NC.fetchRainSlots(home.lat, home.lon); }
    catch (e) { console.warn(`nowcast failed: ${e && e.message ? e.message : e}`); }
    if (!res) {
        log('rain: no data starts_in=- conf=-');
        return { ok: false, source: 'no data' };
    }
    let ims = null;
    try { ims = await fetchIms(home.lat, home.lon, { fetchFn, imsBase: IMS_BASE, nowMs, lang: opts.lang }); }
    catch (e) { ims = null; }
    let warnings = null;
    try { warnings = await fetchWarnings(home.lat, home.lon, { fetchFn, imsBase: IMS_BASE, nowMs, lang: opts.lang }); }
    catch (e) { warnings = null; }
    const states = computeStates(NC, res, ims, nowMs, {
        soonLeadMin: opts.soon_lead_min, soonConfidence: opts.soon_confidence, lang: opts.lang, addon: opts.addon, warnings
    });
    if (opts.dryRun) process.stdout.write(JSON.stringify(states, null, 2) + '\n');
    else if (publisher) await publisher.publish(states);
    const source = states.attributes.source;
    log(`rain: ${source} starts_in=${fmt(states.starts_in)} conf=${fmt(states.confidence)}`);
    return { ok: true, source };
}

// supervisor: async () => HA core config ({ latitude, longitude }).
async function resolveHome({ options = {}, supervisor }) {
    const lat = Number(options.home_lat), lon = Number(options.home_lon);
    if (options.home_lat != null && options.home_lon != null && isFinite(lat) && isFinite(lon)) return { lat, lon };
    const cfg = await supervisor();
    const la = Number(cfg && cfg.latitude), lo = Number(cfg && cfg.longitude);
    if (!isFinite(la) || !isFinite(lo)) throw new Error('Home location unavailable');
    return { lat: la, lon: lo };
}

// Next local time at minute ≡ 1 (mod 5), second 30, strictly after nowMs.
function nextFireMs(nowMs) {
    const d = new Date(nowMs);
    d.setSeconds(30, 0);
    d.setMinutes(d.getMinutes() - (d.getMinutes() % 5) + 1);
    while (d.getTime() <= nowMs) d.setMinutes(d.getMinutes() + 5);
    return d.getTime();
}

// A hung upstream must not stall a round forever (`running` would never clear): every call gets a deadline.
function withTimeout(base, ms = 20000) {
    return (url, init = {}) => base(url, init.signal ? init : { ...init, signal: AbortSignal.timeout(ms) });
}

function browserFetch(base) {
    return (url, init = {}) => {
        if (String(url).startsWith(IMS_BASE)) {
            init = { ...init, headers: { 'User-Agent': BROWSER_UA, Referer: IMS_BASE + '/', ...(init.headers || {}) } };
        }
        return base(url, init);
    };
}

// Counts consecutive rounds without a successful compute; after `threshold` in a row calls
// publisher.markUnknown() once (until a round succeeds again).
function createFailureTracker(publisher, threshold = 3) {
    let fails = 0, flagged = false;
    return async ok => {
        if (ok) { fails = 0; flagged = false; return; }
        fails++;
        if (fails >= threshold && !flagged) {
            flagged = true;
            try { if (publisher && publisher.markUnknown) await publisher.markUnknown(); } catch (e) { /* ignore */ }
        }
    };
}

// Add-on containers are named after the slug with '_' turned into '-' (e.g. "a0d7b954-israeli-weather").
function slugFromHostname(host) {
    const h = String(host || '');
    return /^[a-z0-9]+(-[a-z0-9]+)+$/.test(h) ? h.replace(/-/g, '_') : null;
}

// The add-on's own slug (e.g. "a0d7b954_israeli_weather"), or null outside HA.
async function resolveAddonSlug({ supervisor, hostname }) {
    if (supervisor) {
        try {
            const info = await supervisor();
            const slug = info && info.data && info.data.slug;
            if (slug) return String(slug);
        } catch (e) { /* fall back to the hostname */ }
    }
    return slugFromHostname(hostname);
}

function readOptions() {
    const file = process.env.OPTIONS_FILE || '/data/options.json';
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { return {}; }
}

function hasHomeOverride(options, env = process.env) {
    const has = v => v !== undefined && v !== null && v !== '';
    return (has(env.HOME_LAT) && has(env.HOME_LON)) || (has(options.home_lat) && has(options.home_lon));
}

async function main() {
    const argv = process.argv.slice(2);
    const once = argv.includes('--once'), dryRun = argv.includes('--dry-run');
    const options = readOptions();
    if (options.sensors === false) { console.log('sensors disabled in options; exiting'); process.exit(0); }

    const token = process.env.SUPERVISOR_TOKEN;
    const envHome = process.env.HOME_LAT && process.env.HOME_LON
        ? { home_lat: process.env.HOME_LAT, home_lon: process.env.HOME_LON } : null;
    if (!token && !envHome && !hasHomeOverride(options)) {
        console.error('SUPERVISOR_TOKEN missing and no HOME_LAT/HOME_LON override; cannot continue');
        process.exit(1);
    }
    const timedFetch = withTimeout(globalThis.fetch.bind(globalThis));
    const supGet = async p => {
        const r = await timedFetch(SUPERVISOR + p, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok) throw new Error(`supervisor ${p} status ${r.status}`);
        return r.json();
    };

    const fetchFn = browserFetch(timedFetch);
    const lang = options.language === 'he' ? 'he' : 'en';
    const opts = {
        soon_lead_min: options.soon_lead_min ?? 15,
        soon_confidence: options.soon_confidence ?? 50,
        lang,
        dryRun
    };
    const version = process.env.ADDON_VERSION || 'dev';
    opts.addon = token ? await resolveAddonSlug({ supervisor: () => supGet('/addons/self/info'), hostname: process.env.HOSTNAME }) : null;
    if (opts.addon) console.log(`add-on slug: ${opts.addon}`);

    let home;
    try { home = await resolveHome({ options: envHome || options, supervisor: () => supGet('/core/api/config') }); }
    catch (e) { console.error(`cannot resolve Home location: ${e.message}`); process.exit(1); }

    let publisher = null;
    if (!dryRun) {
        let mode = 'rest', mqtt = null;
        if (token) {
            try {
                const svc = (await supGet('/services/mqtt')).data;
                if (svc && svc.ssl) console.warn('MQTT broker requires TLS, which this client lacks; using REST');
                else if (svc && svc.host) {
                    const { connectMqtt } = require('./mqtt');
                    mqtt = connectMqtt({
                        host: svc.host, port: svc.port, username: svc.username, password: svc.password,
                        clientId: 'rain-radar-' + crypto.randomBytes(3).toString('hex'),
                        will: { topic: AVAILABILITY_TOPIC, payload: OFFLINE, retain: true },
                        keepalive: 60
                    });
                    mode = 'mqtt';
                }
            } catch (e) { console.warn(`MQTT service unavailable (${e.message}); using REST`); }
        }
        console.log(`publishing via ${mode}`);
        publisher = createPublisher({ mode, mqtt, rest: { base: SUPERVISOR, token, fetchFn: timedFetch }, lang, version });
    }

    const NC = loadNowcast({ imsBase: IMS_BASE, fetchFn });
    let running = false, timer = null, stopping = false;
    const track = createFailureTracker(publisher, 3);
    const round = async () => {
        if (running) return { ok: false };
        running = true;
        let r;
        try { r = await runOnce({ NC, fetchFn, home, publisher, opts }); }
        catch (e) { console.error(`run failed: ${e && e.stack || e}`); r = { ok: false }; }
        finally { running = false; }
        await track(r.ok);
        return r;
    };

    const shutdown = async () => {
        stopping = true;
        clearTimeout(timer);
        try { if (publisher) await publisher.close(); } catch (e) { /* ignore */ }
        process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);

    const first = await round();
    if (once) {
        if (publisher) await publisher.close();
        process.exit(first.ok ? 0 : 1);
    }
    const schedule = () => {
        if (stopping) return;
        timer = setTimeout(async () => { await round(); schedule(); }, nextFireMs(Date.now()) - Date.now());
    };
    schedule();
}

if (require.main === module) main().catch(e => { console.error(`runner crashed: ${e && e.stack || e}`); process.exit(1); });

module.exports = { createFailureTracker, runOnce, resolveHome, nextFireMs, hasHomeOverride, readOptions, slugFromHostname, resolveAddonSlug, main };
