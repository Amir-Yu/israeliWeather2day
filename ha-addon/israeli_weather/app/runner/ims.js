'use strict';
// Nearest IMS town to HA's home + its current conditions and next hours.
// Mirrors js/forecast.js (loadForecastLocations, nearestLocation, renderForecast); date/hour
// keys are Israel local time, so the process must run with TZ set.

const { activeWarnings } = require('../js/warnings');

const LOCATIONS_TTL = 24 * 60 * 60 * 1000;
const FORECAST_TTL = 30 * 60 * 1000;
const NEXT_HOURS = 6;
const OUTLOOK_HOURS = 24;
const WARNINGS_TTL = 10 * 60 * 1000;
const WARNINGS_STALE_MAX = 3 * 60 * 60 * 1000;   // keep showing the last good warnings this long if IMS is unreachable

const locCache = new Map();        // lang -> { at, list } (place names come in the sensor language)
const fcCache = new Map();         // town id -> { at, data }
const warnCache = new Map();       // lang -> { at, json }

function _resetCache() { locCache.clear(); fcCache.clear(); warnCache.clear(); }

function distanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

function parseLocations(data) {
    const rid = v => (v === null || v === undefined || v === 'None' || v === '' ? null : String(v));
    return Object.values(data || {})
        .map(l => ({ id: parseInt(l.lid), name: String(l.name).trim(), lat: parseFloat(l.lat), lon: parseFloat(l.lon), park: l.is_park === '1', rid: rid(l.rid), seaRid: rid(l.sea_rid) }))
        .filter(l => l.id && l.name && isFinite(l.lat) && isFinite(l.lon));
}

// locations: IMS locations_info `data` object (or an array already parsed).
function nearestTown(locations, lat, lon) {
    const list = Array.isArray(locations) ? locations : parseLocations(locations);
    let best = null, bestD = Infinity;
    for (const l of list) {
        if (l.park) continue;
        const d = distanceKm(lat, lon, l.lat, l.lon);
        if (d < bestD) { best = l; bestD = d; }
    }
    return best ? { id: best.id, name: best.name, rid: best.rid, seaRid: best.seaRid } : null;
}

const num = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };
const pad = n => String(n).padStart(2, '0');

// data: IMS forecast_data `data` object keyed by date. Returns snapshot without `place`.
function imsSnapshot(data, nowMs) {
    if (!data || typeof data !== 'object') return null;
    const now = new Date(nowMs);
    const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const tomorrowKey = Object.keys(data).find(k => k > todayKey) || todayKey;
    const dayData = data[todayKey]?.hourly ? data[todayKey] : data[tomorrowKey];
    const daily = dayData?.daily || data[tomorrowKey]?.daily || {};

    const nowHour = now.getHours();
    const hourly = dayData?.hourly || {};
    const hourKeys = Object.keys(hourly).sort();
    const nearestKey = hourKeys.find(k => parseInt(k) >= nowHour) || hourKeys[hourKeys.length - 1];
    const cur = nearestKey ? hourly[nearestKey] : null;
    if (!cur) return null;

    const all = [];
    for (const [day, obj] of Object.entries(data)) {
        if (!obj?.hourly) continue;
        for (const [hk, hv] of Object.entries(obj.hourly)) all.push({ day, hour: parseInt(hk), data: hv });
    }
    all.sort((a, b) => a.day === b.day ? a.hour - b.hour : a.day < b.day ? -1 : 1);
    const startIdx = all.findIndex(h => h.day > todayKey || (h.day === todayKey && h.hour > nowHour));
    const next = startIdx < 0 ? [] : all.slice(startIdx, startIdx + NEXT_HOURS);

    return {
        place: null,
        current: {
            temp: num(cur.temperature),
            humidity: num(cur.relative_humidity),
            wind: num(cur.wind_speed),
            gust: num(cur.gust_speed),
            uv: num(daily.maximum_uvi || cur.u_v_i_max || '0'),
            code: cur.weather_code,
        },
        hourly: next.map(h => {
            const [y, m, d] = h.day.split('-').map(Number);
            return { time: new Date(y, m - 1, d, h.hour).toISOString(), temp: num(h.data.temperature), code: h.data.weather_code };
        }),
    };
}

// Next OUTLOOK_HOURS hours after the current one: rain amount (mm) and chance (%) from the IMS hourly forecast.
function rainOutlook(data, nowMs) {
    if (!data || typeof data !== 'object') return null;
    const now = new Date(nowMs);
    const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const nowHour = now.getHours();
    const all = [];
    for (const [day, obj] of Object.entries(data)) {
        if (!obj?.hourly) continue;
        for (const [hk, hv] of Object.entries(obj.hourly)) all.push({ day, hour: parseInt(hk), data: hv });
    }
    all.sort((a, b) => a.day === b.day ? a.hour - b.hour : a.day < b.day ? -1 : 1);
    const start = all.findIndex(h => h.day > todayKey || (h.day === todayKey && h.hour > nowHour));
    if (start < 0) return null;
    return all.slice(start, start + OUTLOOK_HOURS).map(h => {
        const [y, m, d] = h.day.split('-').map(Number);
        return { time: new Date(y, m - 1, d, h.hour).toISOString(), mm: num(h.data.rain) ?? 0, chance: num(h.data.rain_chance) ?? 0 };
    });
}

async function getJson(fetchFn, url, headers) {
    const resp = await fetchFn(url, { headers });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
}

async function findTown(lat, lon, { fetchFn, imsBase, nowMs, lang }) {
    const lg = lang === 'he' ? 'he' : 'en';
    const headers = { 'User-Agent': 'Mozilla/5.0', Referer: imsBase + '/' };
    let locs = locCache.get(lg);
    if (!locs || nowMs - locs.at >= LOCATIONS_TTL) {
        const json = await getJson(fetchFn, `${imsBase}/${lg}/locations_info`, headers);
        const list = parseLocations(json.data);
        if (!list || list.length === 0) throw new Error('empty locations list');
        locs = { at: nowMs, list };
        locCache.set(lg, locs);
    }
    return nearestTown(locs.list, lat, lon);
}

async function fetchIms(lat, lon, { fetchFn = globalThis.fetch, imsBase, nowMs = Date.now(), lang = 'en' } = {}) {
    const headers = { 'User-Agent': 'Mozilla/5.0', Referer: imsBase + '/' };
    try {
        const town = await findTown(lat, lon, { fetchFn, imsBase, nowMs, lang });
        if (!town) return null;
        let fc = fcCache.get(town.id);
        if (!fc || nowMs - fc.at >= FORECAST_TTL) {
            const json = await getJson(fetchFn, `${imsBase}/en/forecast_data/${town.id}`, headers);
            const fresh = { at: nowMs, data: json.data };
            if (!imsSnapshot(fresh.data, nowMs)) return null;   // do not cache an unusable response
            fc = fresh;
            fcCache.set(town.id, fc);
        }
        const snap = imsSnapshot(fc.data, nowMs);
        if (!snap) return null;
        snap.place = town.name;
        snap.outlook = rainOutlook(fc.data, nowMs);
        return snap;
    } catch (e) {
        console.warn(`IMS fetch failed: ${e && e.message ? e.message : e}`);
        return null;
    }
}

// Official IMS warnings that apply to the town nearest to (lat, lon). Cached 10 min; if IMS is unreachable the last
// good answer is reused for up to 3 hours (re-checked against the clock, flagged `stale`), then null.
async function fetchWarnings(lat, lon, { fetchFn = globalThis.fetch, imsBase, nowMs = Date.now(), lang = 'en' } = {}) {
    const lg = lang === 'he' ? 'he' : 'en';
    try {
        const town = await findTown(lat, lon, { fetchFn, imsBase, nowMs, lang: lg });
        if (!town) return null;
        let c = warnCache.get(lg), stale = false;
        if (!c || nowMs - c.at >= WARNINGS_TTL) {
            try {
                const json = await getJson(fetchFn, `${imsBase}/${lg}/ims_alerts`, { 'User-Agent': 'Mozilla/5.0', Referer: imsBase + '/' });
                if (!json || !json.data || !Array.isArray(json.data.alerts)) throw new Error('unexpected alerts response');
                c = { at: nowMs, json };
                warnCache.set(lg, c);
            } catch (e) {
                if (!c || nowMs - c.at >= WARNINGS_STALE_MAX) throw e;
                stale = true;
            }
        }
        const w = activeWarnings(c.json, town, nowMs, lg);
        w.stale = stale;
        w.place = town.name;
        return w;
    } catch (e) {
        console.warn(`IMS warnings failed: ${e && e.message ? e.message : e}`);
        return null;
    }
}

module.exports = { nearestTown, imsSnapshot, rainOutlook, activeWarnings, fetchIms, fetchWarnings, _resetCache };
