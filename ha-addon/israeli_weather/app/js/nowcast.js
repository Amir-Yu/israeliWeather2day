// Rain nowcast and rain text: one copy, shared by the web page and the Home Assistant runner.
//   Browser: <script src="js/nowcast.js"> defines createNowcast(); js/radar.js creates it, js/forecast.js has the canvas loadGrid.
//   Node:    require('./nowcast') → { createNowcast, ... }; tools/nowcast-core.js adds an HTTP/PNG loadGrid.
// No DOM and no shared state: what the code needs from outside comes in through createNowcast's options.
(function (root) {
    'use strict';

    // IMS official bounds from ims.gov.il source (set_satellite_radar_on_map):
    const imsRadarBounds     = [[29.4468656950938161, 31.7662931774178858], [34.5318966003582659, 37.8648132475530090]];

    // Israel's offset from UTC (hours) at a UTC instant, from the time-zone database (Intl), so the
    // summer-time switches (late March, late October) are exact. Without time-zone data (a Node
    // built with small-icu) it falls back to a month rule: +3 h Apr–Sep, +2 h Oct–Mar.
    let israelFormat;
    try {
        israelFormat = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Jerusalem', hourCycle: 'h23',
            year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        });
    } catch (e) { israelFormat = null; }
    function israelOffsetHours(utcMs) {
        if (israelFormat) {
            const p = {};
            for (const { type, value } of israelFormat.formatToParts(new Date(utcMs))) p[type] = value;
            const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
            const h = Math.round((wall - utcMs) / 3600000);
            if (h === 2 || h === 3) return h;
        }
        const month = new Date(utcMs).getUTCMonth(); // 0-indexed
        return (month >= 3 && month <= 8) ? 3 : 2;
    }

    // Parse an IMS "YYYY-MM-DD HH:MM:SS" string (Israel local time) → Unix UTC seconds
    function parseIMSDateTime(str) {
        const wall = new Date(str.replace(' ', 'T') + 'Z').getTime(); // the digits as if they were UTC
        let utc = wall - israelOffsetHours(wall - 2 * 3600000) * 3600000;
        const h = israelOffsetHours(utc);                // right side of a switch: check once more
        utc = wall - h * 3600000;
        return Math.floor(utc / 1000);
    }

    // Numbers that may be overridden, e.g. createNowcast({ overrides: { NC_WET_FRAC: 0.2 } })
    // (tools/nowcast-eval.js --set). Each is declared, with its meaning, inside createNowcast below.
    const TUNABLES = ['RAIN_SLOTS', 'RAIN_BAR_MINUTES', 'RAIN_WET_MM', 'RAIN_MIN_DRY_MIN', 'NC_HORIZON_MIN', 'NC_WET_FRAC', 'NC_BLOCK', 'NC_BLOCK_R', 'NC_BLOCK_MIN', 'NC_BLOCK_SMOOTH', 'RAIN_BREAK_ROWS'];

    // imsBase:   prefix for IMS urls ('proxy-ims' in the page, 'https://ims.gov.il' in Node)
    // loadGrid:  url → Promise<Float32Array rain grid> (canvas in the page, PNG decoder in Node)
    // fetch:     fetch implementation (default: the global fetch, looked up at call time)
    // overrides: { NAME: number } for names in TUNABLES
    function createNowcast({ imsBase = 'proxy-ims', loadGrid, fetch: fetchImpl, overrides = {} } = {}) {
        for (const [k, v] of Object.entries(overrides)) {
            if (!TUNABLES.includes(k)) throw new Error(`unknown nowcast setting "${k}" (known: ${TUNABLES.join(', ')})`);
            if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`nowcast setting ${k} must be a finite number, got ${v}`);
        }
        const tunable = (name, value) => (Object.prototype.hasOwnProperty.call(overrides, name) ? overrides[name] : value);
        // root.fetch(...) as a method call: an unbound window.fetch throws "Illegal invocation" in browsers
        // In the browser every request gets a timeout: one hung request (Open-Meteo, IMS) must not leave the
        // forecast card on its placeholders. An injected fetch (the Node runner) brings its own timeout.
        const FETCH_TIMEOUT_MS = 20000;
        // (An old browser without AbortSignal.timeout just goes without one.)
        const deadline = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined);
        const doFetch = fetchImpl ? (...a) => fetchImpl(...a)
            : (url, init = {}) => { const signal = init.signal || deadline(); return root.fetch(url, signal ? { ...init, signal } : init); };
        if (typeof loadGrid !== 'function') loadGrid = () => Promise.reject(new Error('createNowcast: no loadGrid given'));
        const IMS_RADAR_API = imsBase + '/en/radar_satellite/1';

        // ── Short-term rain ──────────────────────────────────────────────
        // Slots are { time: Date, dur: minutes, mm, wet, src: 'radar' | 'model' }.
        // First hour: radar nowcast (IMS radar frames, extrapolated along their motion, 5-min slots).
        // After that: Open-Meteo model (15-min slots, no API key, CORS-enabled).
        const OPEN_METEO_API = 'https://api.open-meteo.com/v1/forecast';
        const RAIN_SLOTS = tunable('RAIN_SLOTS', 48);           // 48 × 15 min = look 12 h ahead for start/stop times
        const RAIN_BAR_MINUTES = tunable('RAIN_BAR_MINUTES', 6 * 60); // bars drawn for the first 6 h
        const RAIN_WET_MM = tunable('RAIN_WET_MM', 0.1);         // model: below this a 15-min slot counts as dry (trace drizzle ignored)
        const RAIN_MIN_DRY_MIN = tunable('RAIN_MIN_DRY_MIN', 30);     // a break must last ≥ 30 min to count as "stopped"

        async function fetchModelRain(lat, lon, fetchOpts) {
            try {
                const url = `${OPEN_METEO_API}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`
                    + `&minutely_15=precipitation&forecast_minutely_15=${RAIN_SLOTS}&timeformat=unixtime`;
                const resp = await doFetch(url, fetchOpts);
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const m = (await resp.json()).minutely_15;
                if (!m?.time?.length) return null;
                return m.time.map((t, i) => {
                    const mm = m.precipitation[i] ?? 0;
                    return { time: new Date(t * 1000), dur: 15, mm, wet: mm >= RAIN_WET_MM, src: 'model' };
                });
            } catch (e) {
                console.error('Open-Meteo rain fetch failed:', e);
                return null;
            }
        }

        // ── Radar nowcast ───────────────────────────────────────────────
        // Method (back-tested 2026-12-06 on 21 runs: beats "rain stays where it is" up to ~45 min):
        //  1. Read the latest IMSRadar PNG and one ~10–20 min older (2×2 max-pooled → ~1.3 km cells).
        //  2. Motion = the shift that best overlaps the old echo onto the new one (coarse search, then refine).
        //  3. Rain at your spot in L minutes ≈ rain now at (spot − motion × L). Read a small neighbourhood
        //     there (it widens with lead time, since motion error grows) → share of cells with echo.
        const NC_SIZE = 940;             // IMSRadar PNGs are 940×940, Web Mercator over imsRadarBounds
        const NC_G = NC_SIZE / 2;        // working grid (470)
        const NC_HORIZON_MIN = tunable('NC_HORIZON_MIN', 60);       // radar slots cover at most this far past the latest frame (+ alignment)
        const NC_WET_FRAC = tunable('NC_WET_FRAC', 0.3);         // share of neighbourhood with echo to call a slot wet
        // Colour → rain rate (mm/h), roughly: teal/blue light · green moderate · yellow heavy · red very heavy
        function ncRate(r, g, b) {
            if (r > 200 && g < 140) return 30;
            if (r > 150) return 12;
            if (b > g * 0.85) return 1;
            return 4;
        }


        // RGBA (940×940) → Float32 rain-rate grid (470×470), 2×2 max-pooled
        function ncGridFromRGBA(px) {
            const g = new Float32Array(NC_G * NC_G);
            for (let y = 0; y < NC_SIZE; y++) {
                for (let x = 0; x < NC_SIZE; x++) {
                    const i = (y * NC_SIZE + x) * 4;
                    if (px[i + 3] < 128) continue;
                    const r = ncRate(px[i], px[i + 1], px[i + 2]);
                    const k = (y >> 1) * NC_G + (x >> 1);
                    if (r > g[k]) g[k] = r;
                }
            }
            return g;
        }

        // Best shift (dy, dx) mapping echo of `a` onto `b`, searched within ±R cells at step `step`
        // around (cy, cx). Score = overlap / union of the echo areas; `uni` = union size (how much
        // echo the score rests on). Only cells of `b` inside box [y0, y1) × [x0, x1) are compared.
        function ncBestShift(a, b, n, R, step, cy = 0, cx = 0, box = [0, n, 0, n]) {
            let best = { dy: cy, dx: cx, score: -1, uni: 0 };
            const m = Math.abs(cy) + Math.abs(cx) + R + 1;
            const y0 = Math.max(m, box[0]), y1 = Math.min(n - m, box[1]);
            const x0 = Math.max(m, box[2]), x1 = Math.min(n - m, box[3]);
            for (let dy = cy - R; dy <= cy + R; dy += step) {
                for (let dx = cx - R; dx <= cx + R; dx += step) {
                    let inter = 0, uni = 0;
                    for (let y = y0; y < y1; y += step) {
                        const ro = (y - dy) * n - dx, rb = y * n;
                        for (let x = x0; x < x1; x += step) {
                            const ea = a[ro + x] > 0, eb = b[rb + x] > 0;
                            if (ea && eb) inter++;
                            if (ea || eb) uni++;
                        }
                    }
                    const score = uni ? inter / uni : 0;
                    if (score > best.score) best = { dy, dx, score, uni };
                }
            }
            return best;
        }

        function ncLatLonToCell(lat, lon) {
            const [[s, w], [n, e]] = imsRadarBounds;
            const merc = la => Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360));
            const x = (lon - w) / (e - w) * NC_G;
            const y = (merc(n) - merc(lat)) / (merc(n) - merc(s)) * NC_G;
            return { x, y };
        }

        // Pure core (testable without a browser; tools/nowcast-eval.js runs it on archived frames).
        // Rain motion in cells per minute between gridOld (tOld) and gridNow (tNow, unix s):
        // coarse search ±24 cells at step 3, then refine ±2 at step 1. {vy:0, vx:0} if unknown.
        // With `field`, rain in different areas can move differently: the grid is cut into
        // NC_BLOCK-cell blocks and each block with enough echo gets its own shift, searched within
        // ±NC_BLOCK_R cells of the overall one; blocks without enough echo keep the overall motion.
        const NC_NO_MOTION = { vy: 0, vx: 0 };
        const NC_BLOCK = tunable('NC_BLOCK', 24);             // block size in cells (~30 km)
        const NC_BLOCK_R = tunable('NC_BLOCK_R', 6);            // how far a block's shift may differ from the overall one (cells)
        const NC_BLOCK_MIN = tunable('NC_BLOCK_MIN', 60);         // echo cells a block needs before its own shift is trusted
        const NC_BLOCK_SMOOTH = tunable('NC_BLOCK_SMOOTH', 1);       // neighbour-averaging passes over the block vectors
        function ncMotion(gridNow, tNow, gridOld, tOld) {
            const spanMin = (tNow - tOld) / 60;
            if (!gridOld || spanMin <= 0 || !gridNow.some(v => v > 0)) return NC_NO_MOTION;
            const c = ncBestShift(gridOld, gridNow, NC_G, 24, 3);
            const f = ncBestShift(gridOld, gridNow, NC_G, 2, 1, c.dy, c.dx);
            if (!(f.score > 0.2)) return NC_NO_MOTION;
            const motion = { vy: f.dy / spanMin, vx: f.dx / spanMin };
            if (NC_BLOCK_R <= 0) return motion;
            // Per-block shifts (window = block + half a block each side, so edges have context)
            const nb = Math.ceil(NC_G / NC_BLOCK), pad = NC_BLOCK >> 1;
            let dy = new Float32Array(nb * nb).fill(f.dy), dx = new Float32Array(nb * nb).fill(f.dx);
            const w = new Float32Array(nb * nb);
            for (let by = 0; by < nb; by++) {
                for (let bx = 0; bx < nb; bx++) {
                    const box = [by * NC_BLOCK - pad, (by + 1) * NC_BLOCK + pad, bx * NC_BLOCK - pad, (bx + 1) * NC_BLOCK + pad];
                    const bc = ncBestShift(gridOld, gridNow, NC_G, NC_BLOCK_R, 2, f.dy, f.dx, box);
                    if (bc.uni * 4 < NC_BLOCK_MIN || bc.score <= 0.2) continue;              // step 2 sees ¼ of the cells
                    const bf = ncBestShift(gridOld, gridNow, NC_G, 1, 1, bc.dy, bc.dx, box);
                    if (bf.uni < NC_BLOCK_MIN || bf.score <= 0.2) continue;
                    const k = by * nb + bx;
                    dy[k] = bf.dy; dx[k] = bf.dx; w[k] = 1;
                }
            }
            if (!w.some(v => v)) return motion;
            // Smooth: average each block with its neighbours (blocks without echo count as the overall shift)
            for (let pass = 0; pass < NC_BLOCK_SMOOTH; pass++) {
                const ny = new Float32Array(nb * nb), nx = new Float32Array(nb * nb);
                for (let by = 0; by < nb; by++) {
                    for (let bx = 0; bx < nb; bx++) {
                        let sy = 0, sx = 0, sw = 0;
                        for (let j = Math.max(0, by - 1); j <= Math.min(nb - 1, by + 1); j++) {
                            for (let i = Math.max(0, bx - 1); i <= Math.min(nb - 1, bx + 1); i++) {
                                const k = j * nb + i, wt = (j === by && i === bx ? 2 : 1) * (w[k] ? 1 : 0.5);
                                sy += dy[k] * wt; sx += dx[k] * wt; sw += wt;
                            }
                        }
                        ny[by * nb + bx] = sy / sw; nx[by * nb + bx] = sx / sw;
                    }
                }
                dy = ny; dx = nx;
            }
            for (let k = 0; k < nb * nb; k++) { dy[k] /= spanMin; dx[k] /= spanMin; }
            motion.field = { nb, vy: dy, vx: dx };
            return motion;
        }

        // Motion (cells/min) at cell (y, x): the overall one, or bilinear between block centres
        function ncMotionAt(motion, y, x) {
            const F = motion.field;
            if (!F) return motion;
            const fy = Math.min(F.nb - 1, Math.max(0, y / NC_BLOCK - 0.5)), fx = Math.min(F.nb - 1, Math.max(0, x / NC_BLOCK - 0.5));
            const j = Math.min(F.nb - 2, Math.floor(fy)), i = Math.min(F.nb - 2, Math.floor(fx)), ty = fy - j, tx = fx - i;
            const at = (A) => (A[j * F.nb + i] * (1 - tx) + A[j * F.nb + i + 1] * tx) * (1 - ty)
                + (A[(j + 1) * F.nb + i] * (1 - tx) + A[(j + 1) * F.nb + i + 1] * tx) * ty;
            return { vy: at(F.vy), vx: at(F.vx) };
        }

        // 5-min slots for the spot from now until endTime (ms); null if the spot is off the image.
        // The rain reaching the spot `lead` minutes on is found by tracing the motion backwards from
        // the spot, 1 minute at a time (so with per-block motion it follows the local flow).
        function ncForecast(gridNow, tNow, motion, lat, lon, endTime) {
            const { x, y } = ncLatLonToCell(lat, lon);
            if (!(x >= 0 && x < NC_G && y >= 0 && y < NC_G)) return null;
            const { vy, vx } = motion;
            const slots = [];
            const startMs = Math.max(tNow * 1000, Math.floor(Date.now() / 300000) * 300000);
            let py = y, px = x, traced = 0;
            for (let t = startMs; t < endTime; t += 5 * 60000) {
                const lead = (t + 2.5 * 60000 - tNow * 1000) / 60000;          // minutes past the frame
                while (traced < lead) {
                    const dt = Math.min(1, lead - traced), v = ncMotionAt(motion, py, px);
                    py -= v.vy * dt; px -= v.vx * dt; traced += dt;
                }
                const sy = Math.round(py), sx = Math.round(px);
                const r = 2 + Math.floor(lead / 20);                           // 2–5 cells (~3–7 km)
                let echo = 0, cells = 0, rate = 0;
                for (let yy = sy - r; yy <= sy + r; yy++) {
                    for (let xx = sx - r; xx <= sx + r; xx++) {
                        cells++;
                        if (yy < 0 || yy >= NC_G || xx < 0 || xx >= NC_G) continue;
                        const v = gridNow[yy * NC_G + xx];
                        if (v > 0) { echo++; rate += v; }
                    }
                }
                const frac = echo / cells;
                const wet = frac >= NC_WET_FRAC;
                slots.push({ time: new Date(t), dur: 5, mm: wet ? (rate / echo) * 5 / 60 : 0, wet, frac, src: 'radar' });
            }
            return { slots, speedKmh: Math.hypot(vy, vx) * 60 * 1.3 };   // ~1.3 km per cell
        }

        async function fetchRadarRain(lat, lon, endTime, fetchOpts) {
            try {
                const resp = await doFetch(IMS_RADAR_API, fetchOpts);
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const json = await resp.json();
                const items = (json.data?.types?.IMSRadar || [])
                    // a path on the IMS host only ("/…"): imsBase + "@other.host/x" would change the host
                    .filter(it => typeof it.file_name === 'string' && it.file_name.startsWith('/'))
                    .map(it => ({ t: parseIMSDateTime(it.forecast_time), url: imsBase + it.file_name }))
                    .sort((a, b) => a.t - b.t);
                if (!items.length) return null;
                const now = items[items.length - 1];
                if (Date.now() / 1000 - now.t > 30 * 60) return null;          // radar is stale
                const gridNow = await loadGrid(now.url);
                // Older frame ~10–20 min back; IMS sometimes repeats an image, so skip identical ones
                let gridOld = null, tOld = 0;
                for (const it of items.slice(0, -1).reverse()) {
                    const age = (now.t - it.t) / 60;
                    if (age < 10) continue;
                    if (age > 25) break;
                    const g = await loadGrid(it.url).catch(() => null);
                    if (g && !g.every((v, i) => v === gridNow[i])) { gridOld = g; tOld = it.t; break; }
                }
                return ncForecast(gridNow, now.t, ncMotion(gridNow, now.t, gridOld, tOld), lat, lon, endTime);
            } catch (e) {
                console.error('Radar nowcast failed:', e);
                return null;
            }
        }

        // Radar slots up to the first model slot after the radar horizon, then the model
        async function fetchRainSlots(lat, lon, fetchOpts) {
            // Model slots sit on quarter hours: hand over at the first one ≥ 60 min from now
            const modelStart = Math.ceil((Date.now() + NC_HORIZON_MIN * 60000) / 900000) * 900000;
            const [model, radar] = await Promise.all([fetchModelRain(lat, lon, fetchOpts), fetchRadarRain(lat, lon, modelStart, fetchOpts)]);
            const rest = model ? model.filter(s => s.time.getTime() >= (radar ? modelStart : 0)) : [];
            const slots = [...(radar?.slots || []), ...rest];
            return slots.length ? { slots, radarOk: !!radar } : null;
        }

        const hhmm = d => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
        // Same, but says "tomorrow" when the time falls after midnight (12 h look-ahead can cross it)
        // Rain text in each language. The web page uses English; the HA add-on passes its `language` option.
        // Keep the English strings exactly as they are: HA automations and tests match on them.
        // Hebrew "about <time>": the ~ goes on the clock time, after "מחר" ("מחר ~09:15", not "~מחר 09:15")
        const heAbout = t => t.startsWith('מחר ') ? `מחר ~${t.slice(4)}` : `~${t}`;
        const RAIN_TEXT = {
            en: {
                tomorrow: 'tomorrow ', now: 'now',
                dur: (h, m) => h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`,
                drizzle: 'drizzle', mm: t => `~${t} mm`,
                dryAll: hours => `☀️ Dry - no rain in the next ${hours} h`, goodWalk: 'Good time for a walk',
                startSoon: t => `🌦️ Rain starting soon (~${t})`, dryUntil: t => `☀️ Dry until ~${t}`,
                lasting: 'lasting', thenRain: 'then rain',
                leadAtLeast: (lead, t, mm) => `${lead} until at least ${t} · ${mm}`,
                leadUntil: (lead, t, mm) => `${lead} until ~${t} · ${mm}`,
                rainAtLeast: t => `🌧️ Rain until at least ${t}`,
                noBreak: (mm, hours) => `${mm} expected - no dry break in ${hours} h`,
                dryRest: hours => `then dry for the rest of the next ${hours} h`,
                dryNext: t => `then dry until ~${t}`, stops: t => `🌧️ Rain stops ~${t}`,
                window: (from, to, dur, open) => `${from} – ${to}${open ? '+' : ''} (${dur}${open ? '+' : ''})`,
                nextBreak: 'Next break', break15: '15-min break', break60: '1-hour break',
                none: hours => `none in the next ${hours} h`,
            },
            he: {
                tomorrow: 'מחר ', now: 'עכשיו',
                dur: (h, m) => h ? `${h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`}${m ? ` ו־${m} דק׳` : ''}` : `${m} דק׳`,
                drizzle: 'טפטוף', mm: t => `כ־${t} מ״מ`,
                dryAll: hours => `☀️ יבש - אין גשם ב־${hours} השעות הקרובות`, goodWalk: 'זמן טוב לצאת',
                startSoon: t => `🌦️ גשם מתחיל בקרוב (${heAbout(t)})`, dryUntil: t => `☀️ יבש עד ${heAbout(t)}`,
                lasting: 'נמשך', thenRain: 'ואז גשם',
                leadAtLeast: (lead, t, mm) => `${lead} לפחות עד ${t} · ${mm}`,
                leadUntil: (lead, t, mm) => `${lead} עד ${heAbout(t)} · ${mm}`,
                rainAtLeast: t => `🌧️ גשם לפחות עד ${t}`,
                noBreak: (mm, hours) => `${mm} צפויים - אין הפסקה יבשה ב־${hours} השעות הקרובות`,
                dryRest: hours => `ואז יבש עד סוף ${hours} השעות הקרובות`,
                dryNext: t => `ואז יבש עד ${heAbout(t)}`, stops: t => `🌧️ הגשם ייפסק ${heAbout(t)}`,
                // An open-ended window reads "from X onward (at least N)" rather than a "+" that RTL would flip
                window: (from, to, dur, open) => open ? `${from} ואילך (לפחות ${dur})` : `${from} – ${to} (${dur})`,
                nextBreak: 'ההפסקה הבאה', break15: 'הפסקה של רבע שעה', break60: 'הפסקה של שעה',
                none: hours => `אין ב־${hours} השעות הקרובות`,
            },
        };
        const rainText = lang => RAIN_TEXT[lang] || RAIN_TEXT.en;
        const when = (d, L = RAIN_TEXT.en) => (d.toDateString() === new Date(Date.now()).toDateString() ? '' : L.tomorrow) + hhmm(d);
        const slotEnd = s => new Date(s.time.getTime() + s.dur * 60000);
        const fmtDur = (mins, L = RAIN_TEXT.en) => L.dur(mins >= 60 ? Math.floor(mins / 60) : 0, mins >= 60 ? mins % 60 : mins);

        // Index of the first slot of a dry run lasting ≥ minMin minutes, searching from `from`; n if none.
        // (A run still dry at the end of the data counts only if it's long enough.)
        function dryRunStart(slots, from, minMin) {
            for (let i = from; i < slots.length; i++) {
                if (slots[i].wet) continue;
                let mins = 0, j = i;
                while (j < slots.length && !slots[j].wet && mins < minMin) mins += slots[j++].dur;
                if (mins >= minMin) return i;
                i = j;     // too short: skip past this dry run
            }
            return slots.length;
        }

        // Turn slots into "when does it start / stop" text.
        // A rain spell ends only at a dry break of ≥ 30 min, so a short lull
        // inside a shower isn't reported as "stopped".
        function describeRain(slots, lang) {
            const L = rainText(lang);
            const when_ = d => when(d, L);
            const n = slots.length;
            const horizon = when_(slotEnd(slots[n - 1]));
            const hours = Math.round((slotEnd(slots[n - 1]) - Date.now()) / 3600000);
            const firstWet = from => { const i = slots.findIndex((s, k) => k >= from && s.wet); return i < 0 ? n : i; };
            const mm = (a, b) => {               // total over slots [a, b)
                const t = slots.slice(a, b).reduce((s, x) => s + x.mm, 0);
                return t < 0.1 ? L.drizzle : L.mm(t.toFixed(1));
            };

            if (!slots[0].wet) {
                // Dry now
                const start = firstWet(0);
                if (start >= n) return { headline: L.dryAll(hours), detail: L.goodWalk };
                const end = dryRunStart(slots, start, RAIN_MIN_DRY_MIN);
                const mins = Math.round((slots[start].time - Date.now()) / 60000);
                const headline = mins <= 20 ? L.startSoon(when_(slots[start].time)) : L.dryUntil(when_(slots[start].time));
                const lead = mins <= 20 ? L.lasting : L.thenRain;
                const detail = end >= n ? L.leadAtLeast(lead, horizon, mm(start, n))
                                        : L.leadUntil(lead, when_(slots[end].time), mm(start, end));
                return { headline, detail };
            }

            // Raining now
            const end = dryRunStart(slots, 0, RAIN_MIN_DRY_MIN);
            if (end >= n) return { headline: L.rainAtLeast(horizon), detail: L.noBreak(mm(0, n), hours) };
            const next = firstWet(end);
            const detail = next >= n ? L.dryRest(hours) : L.dryNext(when_(slots[next].time));
            return { headline: L.stops(when_(slots[end].time)), detail };
        }

        // Dry slots [w.start, w.end) as minutes and "21:00 – 21:15 (15 min)" text; "+" when it runs past the data.
        function dryWindowMins(slots, w) {
            const n = slots.length;
            const fromDate = w.start === 0 ? new Date(Date.now()) : slots[w.start].time;
            const toDate = w.end >= n ? slotEnd(slots[n - 1]) : slots[w.end].time;
            return { fromDate, toDate, mins: Math.round((toDate - fromDate) / 300000) * 5 };
        }
        function fmtDryWindow(slots, w, L = RAIN_TEXT.en) {
            const n = slots.length;
            const { fromDate, toDate, mins } = dryWindowMins(slots, w);
            const from = w.start === 0 ? L.now : when(fromDate, L);
            // don't repeat "tomorrow" if the window both starts and ends tomorrow
            const sameDay = w.start > 0 && toDate.toDateString() === fromDate.toDateString();
            return L.window(from, sameDay ? hhmm(toDate) : when(toDate, L), fmtDur(mins, L), w.end >= n);
        }

        // Every dry gap, one row each, so no gap in the bars goes unexplained (UI only;
        // findWalkWindows stays as-is for the HA add-on). Lists up to and including the
        // first ≥ 1 h break, at most RAIN_BREAK_ROWS rows; says so if there is no 1-hour break.
        const RAIN_BREAK_ROWS = tunable('RAIN_BREAK_ROWS', 5);
        function listDryBreaks(slots) {
            const n = slots.length;
            const runs = [];
            for (let i = 0; i < n; i++) {
                if (slots[i].wet) continue;
                let j = i;
                while (j < n && !slots[j].wet) j++;
                runs.push({ start: i, end: j });
                i = j;
            }
            if (!runs.length) return [];       // no gap at all: the headline already says so
            const rows = [];
            let long = false, more = 0;
            for (const w of runs) {
                const { mins } = dryWindowMins(slots, w);
                if (mins <= 0) continue;
                const isLong = mins >= 60;
                const row = { label: w.start === 0 ? 'Dry now' : isLong ? '1-hour break' : 'Break', text: fmtDryWindow(slots, w) };
                if (isLong) {                  // always shown, even past the row cap
                    if (more) rows.push({ label: '', text: `+${more} more short break${more > 1 ? 's' : ''}` });
                    rows.push(row); long = true; more = 0; break;
                }
                if (rows.length >= RAIN_BREAK_ROWS) more++; else rows.push(row);
            }
            if (more) rows.push({ label: '', text: `+${more} more short break${more > 1 ? 's' : ''}` });
            if (!long) rows.push({ label: '1-hour break', text: `none in the next ${Math.round((slotEnd(slots[n - 1]) - Date.now()) / 3600000)} h` });
            return rows;
        }

        // Walk windows (dog, supermarket, school run, jog): the first dry stretch lasting ≥ 15 min and the first lasting ≥ 1 h.
        // Each is reported from its start to when rain returns. Returns [{ label, text }].
        function findWalkWindows(slots, lang) {
            const L = rainText(lang);
            const n = slots.length;
            const find = minMin => {
                const start = dryRunStart(slots, 0, minMin);
                if (start >= n) return null;
                let end = start;
                while (end < n && !slots[end].wet) end++;
                return { start, end };
            };
            const fmt = w => fmtDryWindow(slots, w, L);

            const w15 = find(15), w60 = find(60);
            if (!w15) return [];   // no break at all: the headline already says so
            if (w60 && w60.start === w15.start) return [{ label: L.nextBreak, text: fmt(w15) }];
            return [
                { label: L.break15, text: fmt(w15) },
                { label: L.break60, text: w60 ? fmt(w60) : L.none(Math.round((slotEnd(slots[n - 1]) - Date.now()) / 3600000)) },
            ];
        }

        return {
            fetchRainSlots, fetchRadarRain, fetchModelRain,
            describeRain, listDryBreaks, findWalkWindows, dryRunStart,
            ncForecast, ncMotion, ncMotionAt, ncBestShift, ncLatLonToCell, ncGridFromRGBA, ncRate,
            parseIMSDateTime, hhmm, imsRadarBounds,
            NC_SIZE, NC_G, NC_NO_MOTION,
            RAIN_SLOTS, RAIN_BAR_MINUTES, RAIN_WET_MM, RAIN_MIN_DRY_MIN, NC_HORIZON_MIN, NC_WET_FRAC,
            NC_BLOCK, NC_BLOCK_R, NC_BLOCK_MIN, NC_BLOCK_SMOOTH, RAIN_BREAK_ROWS,
        };
    }

    const api = { createNowcast, parseIMSDateTime, imsRadarBounds, TUNABLES };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.createNowcast = createNowcast;
})(typeof globalThis !== 'undefined' ? globalThis : this);
