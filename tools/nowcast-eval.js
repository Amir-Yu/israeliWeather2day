#!/usr/bin/env node
// Score the radar nowcast against what the radar showed later, using the archived IMS frames
// (server.py saves them to radar-archive/). It runs the *same* code as the app: the nowcast
// functions are read out of app.js, so a change there is what gets scored here.
//
//   node tools/nowcast-eval.js                         # all archived days, spots all over Israel
//   node tools/nowcast-eval.js --at 32.08,34.78        # one spot (e.g. home) + start/stop timing
//   node tools/nowcast-eval.js --days 7                # only the last 7 archived days
//   node tools/nowcast-eval.js --set NC_WET_FRAC=0.2   # try another value of a NC_* constant
//   node tools/nowcast-eval.js --dir /path/to/radar-archive
//
// "Truth" is the radar itself at the later time (same neighbourhood rule), not a rain gauge.
// No dependencies: PNGs are decoded with Node's zlib (see nowcast-core.js).

const fs = require('fs');
const path = require('path');
const { decodePNG, loadNowcast } = require('../ha-addon/israeli_weather/app/tools/nowcast-core');

// ── Arguments ─────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const ROOT = path.join(__dirname, '..');
const DIR = opt('--dir', path.join(ROOT, 'radar-archive'));
const AT = opt('--at', null)?.split(',').map(Number);
const DAYS = Number(opt('--days', 0));
const SETS = args.flatMap((a, i) => a === '--set' ? [args[i + 1]] : []);

// ── Load the nowcast code from app.js (shared with the HA runner) ────
const NC = loadNowcast({ appJs: path.join(ROOT, 'ha-addon', 'israeli_weather', 'app', 'app.js'), imsBase: 'https://ims.gov.il', sets: SETS });

// ── Frames ────────────────────────────────────────────────────────────
if (!fs.existsSync(DIR)) { console.error(`No archive at ${DIR}. Run server.py for a while first.`); process.exit(1); }
let days = fs.readdirSync(DIR).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
if (DAYS) days = days.slice(-DAYS);
const frames = [];
for (const d of days) {
    for (const name of fs.readdirSync(path.join(DIR, d))) {
        const m = name.match(/_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})_\d+\.png$/);   // Israel-time stamp
        if (m) frames.push({ t: NC.parseIMSDateTime(`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:00`), file: path.join(DIR, d, name) });
    }
}
frames.sort((a, b) => a.t - b.t);
if (frames.length < 3) { console.error('Need at least 3 archived frames.'); process.exit(1); }

const cache = new Map();          // file → grid; only a sliding window is kept in memory
const grid = f => {
    if (!cache.has(f.file)) {
        const png = decodePNG(fs.readFileSync(f.file));
        if (png.w !== 940 || png.h !== 940) throw new Error('unexpected size ' + f.file);
        cache.set(f.file, NC.ncGridFromRGBA(png.data));
    }
    return cache.get(f.file);
};
const same = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const hasEcho = g => { for (let i = 0; i < g.length; i++) if (g[i] > 0) return true; return false; };

// ── Spots ─────────────────────────────────────────────────────────────
const spots = AT ? [AT] : [];
if (!AT) for (let la = 29.6; la <= 33.25; la += 0.1) for (let lo = 34.3; lo <= 35.85; lo += 0.1) spots.push([la, lo]);

// ── Run ───────────────────────────────────────────────────────────────
const realNow = Date.now;
const observed = (f, la, lo) => { Date.now = () => f.t * 1000; return NC.ncForecast(grid(f), f.t, NC.NC_NO_MOTION, la, lo, f.t * 1000 + 1).slots[0].wet; };
const buckets = {};               // lead bucket → { nc: [hit, miss, fa, cn], ps: [...] }
const add = (arr, p, o) => { arr[p ? (o ? 0 : 2) : (o ? 1 : 3)]++; };
const timing = { start: [], stop: [], startMissed: 0, stopMissed: 0 };
let issues = 0;

for (let i = 0; i < frames.length; i++) {
    const now = frames[i];
    for (const k of cache.keys()) if (!frames.slice(Math.max(0, i - 6), i + 14).some(f => f.file === k)) cache.delete(k);
    const gNow = grid(now);
    // Later frames (≤ 60 min) to verify against; skip issue times with nothing to verify
    const later = frames.slice(i + 1).filter(f => f.t - now.t <= 3600 && f.t - now.t > 0 && (f.t - now.t) % 300 === 0);
    if (!later.length) continue;
    if (!hasEcho(gNow) && !later.some(f => hasEcho(grid(f)))) continue;   // dry everywhere: nothing to learn
    // Older frame 10–25 min back, not identical (same rule as the app)
    let old = null;
    for (let j = i - 1; j >= 0; j--) {
        const age = (now.t - frames[j].t) / 60;
        if (age < 10) continue;
        if (age > 25) break;
        if (!same(grid(frames[j]), gNow)) { old = frames[j]; break; }
    }
    issues++;
    const motion = NC.ncMotion(gNow, now.t, old ? grid(old) : null, old?.t || 0);
    for (const [la, lo] of spots) {
        Date.now = () => now.t * 1000;
        const fc = NC.ncForecast(gNow, now.t, motion, la, lo, now.t * 1000 + 61 * 60000);
        if (!fc) continue;
        const ps = NC.ncForecast(gNow, now.t, NC.NC_NO_MOTION, la, lo, now.t * 1000 + 61 * 60000);
        const obs = later.map(f => ({ L: (f.t - now.t) / 60, wet: observed(f, la, lo) }));
        for (const { L, wet } of obs) {
            const k = L / 5, pf = fc.slots[k]?.wet, pp = ps.slots[k]?.wet;
            if (pf === undefined || (!wet && !pf && !pp)) continue;           // skip all-dry: says nothing
            const b = Math.ceil(L / 15) * 15;
            const B = (buckets[b] ??= { nc: [0, 0, 0, 0], ps: [0, 0, 0, 0] });
            add(B.nc, pf, wet); add(B.ps, pp, wet);
        }
        // Start / stop timing (one spot only): when the state at the spot changes within the hour,
        // how early/late did the nowcast call it?
        if (AT) {
            const now0 = fc.slots[0].wet;
            const change = obs.find(o => o.wet !== now0);
            if (change) {
                const pk = fc.slots.findIndex((s, k) => k > 0 && s.wet !== now0);
                const kind = now0 ? 'stop' : 'start';
                if (pk < 0 || pk * 5 > 60) timing[kind + 'Missed']++;
                else timing[kind].push(pk * 5 - change.L);                     // + = called late
            }
        }
    }
}
Date.now = realNow;

// ── Report ────────────────────────────────────────────────────────────
const pct = x => isFinite(x) ? `${Math.round(x * 100)}%`.padStart(5) : '    –';
const stats = ([h, m, fa, cn]) => ({ acc: (h + cn) / (h + m + fa + cn), pod: h / (h + m), far: fa / (h + fa), n: h + m + fa + cn });
console.log(`Archive: ${days[0]} … ${days[days.length - 1]} · ${frames.length} frames · ${issues} forecast times with rain around`);
console.log(`Spots: ${AT ? AT.join(', ') : spots.length + ' across Israel'} · NC_WET_FRAC=${NC.NC_WET_FRAC}${SETS.length ? ' · ' + SETS.join(' ') : ''}`);
if (!Object.keys(buckets).length) { console.log('No rain to score yet.'); process.exit(0); }
console.log('\nlead ≤   right (nowcast / rain-stays-put)   caught rain   false alarms     n');
for (const b of Object.keys(buckets).map(Number).sort((a, b) => a - b)) {
    const s = stats(buckets[b].nc), p = stats(buckets[b].ps);
    console.log(`${String(b).padStart(3)} min      ${pct(s.acc)} / ${pct(p.acc)}               ${pct(s.pod)}         ${pct(s.far)}     ${String(s.n).padStart(6)}`);
}
console.log('(right = share of cases where nowcast or truth said rain that it got right; caught = rain that came\n and was predicted; false alarms = predicted rain that did not come)');
if (AT) {
    const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
    const show = (k, label) => {
        const a = timing[k];
        console.log(`${label}: ${a.length} called · median ${isFinite(med(a)) ? (med(a) > 0 ? '+' : '') + med(a) + ' min' : '–'}`
            + ` · within ±10 min: ${a.length ? Math.round(a.filter(x => Math.abs(x) <= 10).length / a.length * 100) : 0}%`
            + ` · not foreseen: ${timing[k + 'Missed']}   (+ = called late, − = called early)`);
    };
    console.log('');
    show('start', 'Rain start');
    show('stop', 'Rain stop ');
}
