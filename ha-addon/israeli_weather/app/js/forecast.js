// Forecast card: IMS locations (offline fallback list + live list), the IMS forecast, the rain
// start/stop card (from nowcast.js), refresh, and the "nearest location" logic.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// IMS city IDs (from ims.gov.il / ims-custom-component)
// IMS forecast locations. The live list (/en/locations_info: cities + parks, with coordinates)
// is loaded at startup; this copy of the cities is the offline fallback.
// NB: the previous hand-written list had wrong ids (e.g. "Eilat" was id 36 = Elad).
const IMS_LOCATIONS_API = 'proxy-ims/en/locations_info';
const IMS_CITIES_FALLBACK = [
    [1,'Jerusalem',31.7780,35.2000], [2,'Tel Aviv Coast',32.0821,34.7802], [3,'Haifa',32.7900,34.9900],
    [4,'Rishon le Zion',31.9640,34.8040], [5,'Petah Tiqva',32.0869,34.8882], [6,'Ashdod',31.8011,34.6410],
    [7,'Netania',32.3285,34.8565], [8,'Beer Sheva',31.2497,34.7997], [9,'Bnei Brak',32.0868,34.8363],
    [10,'Holon',32.0171,34.7688], [11,'Ramat Gan',32.0822,34.8141], [12,'Asheqelon',31.6654,34.5638],
    [13,'Rehovot',31.8982,34.8085], [14,'Bat Yam',32.0161,34.7413], [15,'Bet Shemesh',31.7498,34.9864],
    [16,'Kfar Sava',32.1726,34.9080], [17,'Herzliya',32.1643,34.8423], [18,'Hadera',32.4351,34.9136],
    [19,'Modiin',31.8960,35.0199], [20,'Ramla',31.9308,34.8686], [21,'Raanana',32.1807,34.8709],
    [22,'Modiin Illit',31.9330,35.0431], [23,'Rahat',31.3921,34.7581], [24,'Hod Hasharon',32.1555,34.8975],
    [25,'Givatayim',32.0686,34.8078], [26,'Kiryat Ata',32.8051,35.1056], [27,'Nahariya',33.0070,35.0979],
    [28,'Beitar Illit',31.6977,35.1205], [29,'Um al-Fahm',32.5165,35.1517], [30,'Kiryat Gat',31.6086,34.7718],
    [31,'Eilat',29.5552,34.9511], [32,'Rosh Haayin',32.0970,34.9443], [33,'Afula',32.6094,35.2901],
    [34,'Nes-Ziona',31.9288,34.8010], [35,'Akko',32.9249,35.0713], [36,'Elad',32.0492,34.9487],
    [37,'Ramat Hasharon',32.1436,34.8435], [38,'Karmiel',32.9205,35.3033], [39,'Yavneh',31.8736,34.7452],
    [40,'Tiberias',32.7920,35.5390], [41,'Tayibe',32.2693,35.0054], [42,'Kiryat Motzkin',32.8321,35.0735],
    [43,'Shfaram',32.8051,35.1707], [44,'Nof Hagalil',32.7086,35.3169], [45,'Kiryat Yam',32.8438,35.0671],
    [46,'Kiryat Bialik',32.8312,35.0821], [47,'Kiryat Ono',32.0598,34.8554],
    [48,'Maale Adumim',31.7788,35.2989], [49,'Or Yehuda',32.0300,34.8460], [50,'Zefat',32.9707,35.4959],
    [51,'Netivot',31.4257,34.5949], [52,'Dimona',31.0654,35.0320], [53,'Tamra',32.8511,35.2070],
    [54,'Sakhnin',32.8664,35.2936], [55,'Yehud-Monosson',32.0328,34.8820],
    [56,'Baka al-Gharbiya',32.4118,35.0380], [57,'Ofakim',31.3149,34.6208],
    [58,'Givat Shmuel',32.0769,34.8480], [59,'Tira',32.2341,34.9545], [60,'Arad',31.2558,35.2122],
    [61,'Migdal Haemek',32.6780,35.2390], [62,'Sderot',31.5240,34.6006], [63,'Araba',32.8510,35.3384],
    [64,'Nesher',32.7707,35.0448], [65,'Kiryat Shmona',33.2094,35.5696], [66,'Yokneam Illit',32.6599,35.1100],
    [67,'Kafr Qassem',32.1142,34.9771], [68,'Kfar Yona',32.3188,34.9362], [69,'Qalansawa',32.2855,34.9830],
    [70,'Kiryat Malachi',31.7320,34.7406], [71,'Maalot-Tarshiha',33.0161,35.2745],
    [72,'Tirat Carmel',32.7616,34.9723], [73,'Ariel',32.1044,35.1710], [74,'Or Akiva',32.5081,34.9176],
    [75,'Bet Shean',32.4982,35.5039], [76,'Mizpe Ramon',30.6095,34.8011], [77,'Lod',31.9481,34.8960],
    [78,'Nazareth',32.7005,35.2956], [79,'Qazrin',32.9927,35.6887], [80,'En Gedi',31.4664,35.3880],
    [81,'Ganei Tikva',32.0600,34.8750], [82,'Beer Yaakov',31.9440,34.8400], [83,'Maghar',32.8870,35.4120],
    [84,'Tel Aviv - Yafo',32.1300,34.8324], [613,'Tel Yosef',32.5572,35.3625], [702,'Gilgal',31.9973,35.4511],
    [703,'Maale Gilboa',32.4800,35.4200], [704,'Makhtesh Ramon',30.6216,34.9300],
    [705,'Neot Semadar',30.0508,35.0274], [706,'Red Canyon',29.6813,34.8755], [707,'Hazeva',30.7658,35.2811],
    [708,'Bruchin',32.0822,35.0941], [709,'Itamar',32.1747,35.3091], [710,'Tal Menashe',32.4831,35.1607],
    [711,'Rosh Zorim',31.6678,35.1253], [712,'Nokdim',31.6453,35.2441], [713,'Qiryat Arba',31.5292,35.1169],
    [714,'Sosia',31.4045,35.1040], [715,'Negohot',31.4931,34.9833], [717,'Mount Hermon',33.3296,35.7845],
    [718,'Mevaseret Zion',31.7985,35.1458], [719,'Pardes Hanna-Karkur',32.4768,34.9760],
];
let forecastLocations = IMS_CITIES_FALLBACK.map(([id, name, lat, lon]) => ({ id, name, lat, lon, park: false }));

// 'auto' = nearest city to the device location (or the map centre); otherwise a pinned IMS id
let forecastCityChoice = store.getItem('forecastCity') || 'auto';
let forecastCityId = forecastCityChoice === 'auto' ? 84 : parseInt(forecastCityChoice) || 84;

// ── Forecast Panel ────────────────────────────────────────────────
let forecastVisible = store.getItem('forecastVisible') === 'true';

function weatherCodeIcon(code, hourInt) {
    const isNight = hourInt !== undefined && (hourInt < 6 || hourInt >= 20);
    const c = parseInt(code) || 0;
    if (c >= 1010 && c <= 1030) return isNight ? '🌙' : '☀️';
    if (c >= 1060 && c <= 1080) return isNight ? '🌛' : '⛅';
    if (c >= 1140 && c <= 1160) return '☁️';
    if (c >= 1220 && c <= 1260) return '🌦️';
    if (c >= 1270 && c <= 1290) return '🌫️';
    if (c >= 1310 && c <= 1350) return '⛈️';
    if (c >= 1510 && c <= 1590) return '🌧️';
    return isNight ? '🌙' : '🌡️';
}

function windDirArrow(id) {
    const dirs = ['↑','↗','→','↘','↓','↙','←','↖','↑','↗','→','↘','↓','↙','←','↖'];
    return dirs[(parseInt(id) - 1) % 16] || '→';
}

// Every request of the card has a deadline: one that hangs must not keep the whole card blank
const FORECAST_FETCH_TIMEOUT_MS = 15000;
const withDeadline = opts => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? { ...opts, signal: AbortSignal.timeout(FORECAST_FETCH_TIMEOUT_MS) } : opts);

async function fetchForecast(cityId, fetchOpts) {
    try {
        const resp = await fetch(IMS_FORECAST_API + cityId, withDeadline(fetchOpts));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const json = await resp.json();
        return json.data;
    } catch (e) {
        console.error('Forecast fetch failed:', e);
        return null;
    }
}

// <span class="cls">text</span>, the text set as text
function textSpan(cls, text) {
    const s = document.createElement('span');
    s.className = cls;
    s.textContent = text;
    return s;
}

// "<value><span class="fc-unit">unit</span><after>" without parsing any of it as HTML
function setValueWithUnit(id, value, unit, after = '') {
    const parts = [String(value), textSpan('fc-unit', unit)];
    if (after) parts.push(after);
    document.getElementById(id).replaceChildren(...parts);
}

function renderForecast(data) {
    if (!data) {
        // Say so instead of leaving the empty placeholders as if nothing were wrong
        document.getElementById('fcUpdated').textContent = 'Forecast unavailable - tap refresh';
        return;
    }

    // Find today + nearest hourly data
    const now = new Date();
    // Local date (toISOString is UTC — between 00:00 and 02:00/03:00 Israel time it gave yesterday)
    const todayKey = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
    const tomorrowKey = Object.keys(data).find(k => k > todayKey) || todayKey;

    // Prefer today if it has hourly data, otherwise tomorrow
    const dayData = data[todayKey]?.hourly ? data[todayKey] : data[tomorrowKey];
    const daily   = dayData?.daily || data[tomorrowKey]?.daily || {};

    // Current / nearest hour
    const nowHour = now.getHours();
    const hourly  = dayData?.hourly || {};
    const hourKeys = Object.keys(hourly).sort();
    const nearestKey = hourKeys.find(k => parseInt(k) >= nowHour) || hourKeys[hourKeys.length - 1];
    const current = nearestKey ? hourly[nearestKey] : null;

    const updated = now.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const basis = forecastCityChoice !== 'auto' ? 'Pinned location'
        : autoSource === 'device' ? '📍 Nearest to your location'
        : '📍 Nearest to map centre';
    const hhmm = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    document.getElementById('fcBasis').textContent = basis;
    document.getElementById('fcUpdated').textContent = `IMS · Open-Meteo · ${hhmm}`;
    document.getElementById('fcUpdated').title = `Updated ${updated}`;

    if (current) {
        document.getElementById('fcNowIcon').textContent  = weatherCodeIcon(current.weather_code, nowHour);
        document.getElementById('fcTemp').textContent     = `${current.temperature}°`;
        document.getElementById('fcHumidity').textContent = `${current.relative_humidity}%`;
        document.getElementById('fcUV').textContent       = daily.maximum_uvi || current.u_v_i_max || '0';
        // IMS values go in as text (never HTML): the page runs inside Home Assistant's origin
        setValueWithUnit('fcWind', current.wind_speed, ' km/h', ' ' + windDirArrow(current.wind_direction_id));
        setValueWithUnit('fcGust', current.gust_speed, ' km/h');
    }

    const cityName = forecastLocations.find(c => c.id === forecastCityId)?.name || '';
    const rawDesc = dayData?.country?.description?.trim() || '';
    const firstSentence = rawDesc.split(/\.\s+/)[0].replace(/^[\s.:]+|[\s.:]+$/g, '');
    const descEl = document.getElementById('fcDesc');
    descEl.textContent = firstSentence || cityName;
    descEl.title = rawDesc;

    // Build next 6 hours from hourly data across today + tomorrow
    const allHourly = [];
    for (const [day, dayObj] of Object.entries(data)) {
        if (!dayObj.hourly) continue;
        for (const [hk, hv] of Object.entries(dayObj.hourly)) {
            allHourly.push({ day, hour: parseInt(hk), data: hv });
        }
    }
    allHourly.sort((a, b) => a.day === b.day ? a.hour - b.hour : a.day < b.day ? -1 : 1);

    const startIdx = allHourly.findIndex(h => h.day > todayKey || (h.day === todayKey && h.hour > nowHour));
    const start = startIdx < 0 ? allHourly.length : startIdx;
    const nextHours = allHourly.slice(start, start + 6);

    const strip = document.getElementById('fcHours');
    strip.innerHTML = '';
    nextHours.forEach(h => {
        const hourStr = `${String(h.hour).padStart(2,'0')}:00`;
        const item = document.createElement('div');
        item.className = 'fc-hour';
        const icon = textSpan('fc-h-icon', weatherCodeIcon(h.data.weather_code, h.hour));
        icon.setAttribute('aria-hidden', 'true');
        const chance = parseInt(h.data.rain_chance) || 0;
        const rainMm = parseFloat(h.data.rain) || 0;
        const rain = textSpan('fc-h-rain' + (chance < 10 ? ' fc-h-rain-low' : ''), `${chance}%`);
        rain.title = `Chance of rain ${chance}%` + (rainMm > 0 ? `, ${rainMm} mm` : '');
        item.append(textSpan('fc-h-hour', hourStr), icon, textSpan('fc-h-temp', `${h.data.temperature}°`), rain);
        item.setAttribute('aria-label', `${hourStr}: ${h.data.temperature} degrees, ${chance}% chance of rain`);
        strip.appendChild(item);
    });
}

// ── Official IMS weather warnings for the chosen town ────────────
const IMS_ALERTS_API = 'proxy-ims/en/ims_alerts';
const WARNINGS_STALE_MS = 3 * 60 * 60 * 1000;   // IMS unreachable: keep showing the last answer this long
let lastAlerts = null;                            // { json, at }

async function fetchAlerts(fetchOpts) {
    try {
        const resp = await fetch(IMS_ALERTS_API, withDeadline(fetchOpts));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const json = await resp.json();
        if (!json || !json.data || !Array.isArray(json.data.alerts)) throw new Error('unexpected response');
        lastAlerts = { json, at: Date.now() };
    } catch (e) {
        console.warn('IMS warnings unavailable:', e);
    }
    return lastAlerts && Date.now() - lastAlerts.at < WARNINGS_STALE_MS ? lastAlerts.json : null;
}

function warningUntil(iso) {
    return new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

// Settings → "Weather warnings (IMS)", or warn=0|1 in the URL. On unless switched off.
const warningsEnabled = () => store.getItem('showWarnings') !== 'false';

// IMS wording goes in as text (never HTML): the page runs inside Home Assistant's origin
function renderWarnings(json) {
    const el = document.getElementById('fcWarn');
    const city = forecastLocations.find(l => l.id === forecastCityId);
    const w = warningsEnabled() && json && city && (city.rid || city.seaRid)
        ? imsWarnings.activeWarnings(json, { rid: city.rid, seaRid: city.seaRid }, Date.now(), 'en', s => parseIMSDateTime(s) * 1000)
        : null;
    if (!w || w.count === 0) { el.hidden = true; el.replaceChildren(); el.className = 'fc-warn'; return; }
    el.className = 'fc-warn fc-warn-' + w.level;
    el.replaceChildren(...w.warnings.map(x => {
        const d = document.createElement('details');
        d.className = 'fc-warn-item';
        const s = document.createElement('summary');
        s.append(textSpan('fc-warn-head', `${x.severity}: ${x.type}`), textSpan('fc-warn-until', `until ${warningUntil(x.to)}`));
        const body = textSpan('fc-warn-text', x.text || x.title);
        d.append(s, body);
        return d;
    }));
    el.hidden = false;
}

// ── Short-term rain / radar nowcast ─────────────────────────────
// The nowcast itself is in nowcast.js (shared with the HA add-on). Only the browser
// image loader lives here: it needs a canvas to read the radar PNG's pixels.
const ncImageCache = new Map();  // url → grid (frames never change once published)
function ncLoadGrid(url) {
    if (ncImageCache.has(url)) return ncImageCache.get(url);
    const p = new Promise((resolve, reject) => {
        const img = new Image();
        const timer = setTimeout(() => { img.onload = img.onerror = null; img.src = ''; reject(new Error('radar image timed out: ' + url)); }, 20000);
        img.onload = () => {
            clearTimeout(timer);
            const c = document.createElement('canvas');
            c.width = c.height = NC_SIZE;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0, NC_SIZE, NC_SIZE);
            resolve(ncGridFromRGBA(ctx.getImageData(0, 0, NC_SIZE, NC_SIZE).data));
        };
        img.onerror = () => { clearTimeout(timer); reject(new Error('radar image failed: ' + url)); };
        img.src = url;
    });
    p.catch(() => ncImageCache.delete(url));
    ncImageCache.set(url, p);
    if (ncImageCache.size > 12) ncImageCache.delete(ncImageCache.keys().next().value);
    return p;
}

function renderRainNowcast(res) {
    const box = document.getElementById('fcRain');
    if (!res) { box.hidden = true; return; }
    box.hidden = false;
    const { slots, radarOk } = res;

    const { headline, detail } = describeRain(slots);
    document.getElementById('fcRainHead').textContent = headline;
    document.getElementById('fcRainSum').textContent = detail;
    const walks = listDryBreaks(slots);
    const breaksEl = document.getElementById('fcRainBreaks');
    breaksEl.innerHTML = '';
    walks.forEach(w => {
        const row = document.createElement('div');
        const label = document.createElement('span');
        label.className = 'fc-rain-break-label';
        label.textContent = w.label;
        const val = document.createElement('span');
        val.textContent = w.text;
        row.append(label, val);
        breaksEl.appendChild(row);
    });
    // Colour key: what one bar means (radar bars are 5 min, model bars 15 min)
    document.getElementById('fcRainSrc').innerHTML = radarOk
        ? '<i class="fc-key radar"></i>IMS radar, 5 min per bar · <i class="fc-key"></i>forecast model, 15 min per bar'
        : 'Radar unavailable · <i class="fc-key"></i>forecast model, 15 min per bar';
    const summary = `${headline}. ${detail}. ` + walks.map(w => w.label ? `${w.label}: ${w.text}` : w.text).join('. ');

    // Bars for the first 6 h; width ∝ slot length, height on a sqrt scale of the rate
    // (10 mm/h fills the bar) so drizzle is still visible
    const bars = document.getElementById('fcRainBars');
    bars.innerHTML = '';
    const t0 = slots[0].time.getTime();
    const shown = slots.filter(s => s.time.getTime() < t0 + RAIN_BAR_MINUTES * 60000);
    bars.style.gridTemplateColumns = shown.map(s => `${s.dur}fr`).join(' ');
    shown.forEach(s => {
        const bar = document.createElement('div');
        bar.className = 'fc-rain-bar' + (s.wet ? '' : ' dry') + (s.src === 'radar' ? ' radar' : '');
        const rate = s.mm * 60 / s.dur;
        bar.style.height = s.wet ? `${Math.min(100, 15 + 85 * Math.sqrt(rate / 10))}%` : '2px';
        bar.title = `${hhmm(s.time)}: ${s.src === 'radar' ? (s.wet ? `rain (radar, ~${rate.toFixed(0)} mm/h)` : 'dry (radar)') : `${s.mm.toFixed(1)} mm`}`;
        bars.appendChild(bar);
    });
    bars.setAttribute('aria-label', `Rain, next 6 hours: ${summary}`);
}

let forecastRequest = 0;
// fresh=true (refresh button): revalidate with the servers instead of using the HTTP cache
async function loadForecast({ fresh = false } = {}) {
    const req = ++forecastRequest;
    const fetchOpts = fresh ? { cache: 'no-cache' } : undefined;
    // Rain start/stop is for *your* spot: exact device position in auto mode, else the chosen town
    const city = forecastLocations.find(l => l.id === forecastCityId);
    const loc = forecastCityChoice === 'auto' && devicePosition
        ? { lat: devicePosition.lat, lon: devicePosition.lng } : city;
    // Each part is drawn as soon as it arrives: a slow rain or warnings request must not hide the forecast.
    // `stale()`: a newer city was requested meanwhile, so this answer is dropped.
    const stale = () => req !== forecastRequest;
    const part = (promise, draw) => promise.then(v => { if (!stale()) draw(v); })
        .catch(e => console.error('Forecast card part failed:', e));
    await Promise.all([
        part(fetchForecast(forecastCityId, fetchOpts), data => { if (data) forecastLoadedAt = Date.now(); renderForecast(data); }),
        part(loc ? fetchRainSlots(loc.lat, loc.lon, fetchOpts) : Promise.resolve(null), rain => { if (rain) forecastLoadedAt = Date.now(); renderRainNowcast(rain); }),
        part(warningsEnabled() ? fetchAlerts(fetchOpts) : Promise.resolve(null), renderWarnings),
    ]);
}

// Auto-refresh of the open forecast card. Goes by wall-clock age, not timer ticks:
// timers are throttled/frozen in background tabs and during sleep (same as the radar).
let forecastLoadedAt = 0;
const FORECAST_REFRESH_MS = 5 * 60 * 1000;   // radar: new frame every 5 min
function refreshForecastIfStale() {
    if (!forecastVisible || document.hidden) return;
    if (Date.now() - forecastLoadedAt < FORECAST_REFRESH_MS) return;
    forecastLoadedAt = Date.now();             // one attempt per period, even while it's in flight
    loadForecast({ fresh: true });             // revalidate: an HTTP-cached copy could be old
}

// ── Refresh button: new location fix (auto mode) + fresh data → recalculated odds ──
function freshDevicePosition(timeoutMs = 8000) {
    return new Promise(resolve => {
        if (!navigator.geolocation) return resolve(null);
        navigator.geolocation.getCurrentPosition(
            pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            () => resolve(null),
            { maximumAge: 0, timeout: timeoutMs }   // explicit refresh → a brand-new fix
        );
    });
}

let forecastRefreshing = false;
async function refreshForecast() {
    if (forecastRefreshing) return;
    forecastRefreshing = true;
    const btn = document.getElementById('fcRefresh');
    const card = document.querySelector('#forecastPanel .fc-card');
    btn.classList.add('spinning');
    btn.disabled = true;
    card.setAttribute('aria-busy', 'true');
    try {
        if (forecastCityChoice === 'auto') {
            // Only re-ask for a fix if we already had one (never trigger a new permission prompt here)
            const pos = devicePosition ? await freshDevicePosition() : null;
            if (pos) devicePosition = pos;
            resolveAutoCity();
        }
        await loadForecast({ fresh: true });
    } finally {
        forecastRefreshing = false;
        btn.classList.remove('spinning');
        btn.disabled = false;
        card.removeAttribute('aria-busy');
    }
}

// ── Nearest forecast location ────────────────────────────────────
let devicePosition = null;   // { lat, lng } from the browser, once granted
let autoSource = null;       // 'device' | 'map'

function distanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

function nearestLocation(lat, lng) {
    let best = null, bestD = Infinity;
    for (const l of forecastLocations) {
        if (l.park) continue;   // parks are pickable by hand, but "nearest" means a town
        const d = distanceKm(lat, lng, l.lat, l.lon);
        if (d < bestD) { best = l; bestD = d; }
    }
    return best;
}

// In auto mode, point forecastCityId at the nearest town. Returns true if it changed.
function resolveAutoCity() {
    if (forecastCityChoice !== 'auto') return false;
    const from = devicePosition || map.getCenter();
    autoSource = devicePosition ? 'device' : 'map';
    const near = nearestLocation(from.lat, from.lng);
    if (!near) return false;
    const changed = near.id !== forecastCityId;
    forecastCityId = near.id;
    updateAutoOption();
    return changed;
}

function updateAutoOption() {
    const opt = document.getElementById('fcAutoOption');
    if (!opt) return;
    const name = forecastCityChoice === 'auto'
        ? forecastLocations.find(l => l.id === forecastCityId)?.name
        : null;
    opt.textContent = name ? `📍 ${name}` : '📍 Nearest to me';
    fitCitySelect();
}

// A <select> is as wide as its longest option; size it to the *selected* name instead,
// so the ▾ sits right after the city name.
function fitCitySelect() {
    const sel = document.getElementById('fcCitySelect');
    const text = sel.selectedOptions[0]?.textContent || '';
    // Measure with a canvas: an off-screen DOM probe (left:-9999px) widens the scroll area
    // in this RTL page (overflow to the left is scrollable) and broke the whole layout.
    const ctx = fitCitySelect.ctx || (fitCitySelect.ctx = document.createElement('canvas').getContext('2d'));
    ctx.font = getComputedStyle(sel).font || 'bold 16px Arial';
    sel.style.width = Math.ceil(ctx.measureText(text).width) + 44 + 'px';   // + padding, arrow, emoji slack
}

function setDevicePosition(lat, lng) {
    devicePosition = { lat, lng };
    if (resolveAutoCity() && forecastVisible) loadForecast();
    else if (forecastVisible && forecastCityChoice === 'auto') loadForecast();   // refresh footer basis
}

// Ask the browser for the device location (only when the forecast is actually shown in
// auto mode). Denied/unavailable → we simply keep using the map centre.
async function requestDevicePosition() {
    if (devicePosition || !navigator.geolocation || forecastCityChoice !== 'auto') return;
    try {
        const perm = await navigator.permissions?.query({ name: 'geolocation' });
        if (perm?.state === 'denied') return;
    } catch (e) { /* Permissions API unsupported — just try */ }
    navigator.geolocation.getCurrentPosition(
        pos => setDevicePosition(pos.coords.latitude, pos.coords.longitude),
        () => {},
        { maximumAge: 10 * 60 * 1000, timeout: 15000 }
    );
}

// Live list from IMS (more places, with coordinates); keeps the fallback on failure
async function loadForecastLocations() {
    try {
        const json = await (await fetch(IMS_LOCATIONS_API)).json();
        const list = Object.values(json.data || {})
            .map(l => ({ id: parseInt(l.lid), name: String(l.name).trim(), lat: parseFloat(l.lat), lon: parseFloat(l.lon), park: l.is_park === '1',
                         rid: imsRegionId(l.rid), seaRid: imsRegionId(l.sea_rid) }))
            .filter(l => l.id && l.name && isFinite(l.lat) && isFinite(l.lon));
        if (list.length) forecastLocations = list;
    } catch (e) {
        console.warn('IMS locations list unavailable, using built-in cities', e);
    }
}

function imsRegionId(v) { return v === null || v === undefined || v === '' || v === 'None' ? null : String(v); }

function populateCitySelect() {
    const sel = document.getElementById('fcCitySelect');
    sel.innerHTML = '';
    const auto = new Option('📍 Nearest to me', 'auto');
    auto.id = 'fcAutoOption';
    sel.add(auto);
    const byName = (a, b) => a.name.localeCompare(b.name);
    [['Cities', forecastLocations.filter(l => !l.park)], ['Parks & nature', forecastLocations.filter(l => l.park)]]
        .forEach(([label, items]) => {
            if (!items.length) return;
            const group = document.createElement('optgroup');
            group.label = label;
            items.sort(byName).forEach(l => group.appendChild(new Option(l.name, l.id)));
            sel.appendChild(group);
        });
    // A pinned id that no longer exists → back to auto
    if (forecastCityChoice !== 'auto' && !forecastLocations.some(l => l.id === forecastCityId)) {
        forecastCityChoice = 'auto';
    }
    sel.value = forecastCityChoice === 'auto' ? 'auto' : String(forecastCityId);
    updateAutoOption();
}

function toggleForecastPanel() {
    forecastVisible = !forecastVisible;
    // Forecast and satellite share the same screen space — never show both
    if (forecastVisible && satVisible) toggleSatPanel();
    store.setItem('forecastVisible', forecastVisible);
    const panel = document.getElementById('forecastPanel');
    const btn   = document.getElementById('forecastToggleBtn');
    panel.style.display = forecastVisible ? 'block' : 'none';
    document.body.classList.toggle('fc-open', forecastVisible);
    btn.classList.toggle('active', forecastVisible);
    btn.setAttribute('aria-pressed', String(forecastVisible));
    if (forecastVisible) {
        resolveAutoCity();
        loadForecast();
        requestDevicePosition();
    }
    syncPanelWithCards();
}

// Populate city dropdown
function initForecastUI() {
    const sel = document.getElementById('fcCitySelect');
    populateCitySelect();

    sel.addEventListener('change', () => {
        if (sel.value === 'auto') {
            forecastCityChoice = 'auto';
            resolveAutoCity();
            requestDevicePosition();
        } else {
            forecastCityChoice = sel.value;     // pinned by hand — stop auto-following
            forecastCityId = parseInt(sel.value);
            updateAutoOption();
        }
        store.setItem('forecastCity', forecastCityChoice);
        fitCitySelect();
        loadForecast();
    });

    // Upgrade to the full IMS list (adds towns + parks); re-resolve "nearest" with it
    loadForecastLocations().then(() => {
        populateCitySelect();
        if (resolveAutoCity() && forecastVisible) loadForecast();
        // The warnings need the town's region id, which only this list has: redraw them if they came in first
        else if (lastAlerts) renderWarnings(lastAlerts.json);
    });

    // Without a device location, "nearest" follows the map as you pan
    map.on('moveend', () => {
        if (forecastVisible && !devicePosition && resolveAutoCity()) loadForecast();
    });

    document.getElementById('forecastToggleBtn').addEventListener('click', toggleForecastPanel);
    document.getElementById('fcClose').addEventListener('click', toggleForecastPanel);
    document.getElementById('fcRefresh').addEventListener('click', refreshForecast);

    const warnBox = document.getElementById('showWarnings');
    warnBox.checked = warningsEnabled();
    warnBox.addEventListener('change', () => {
        store.setItem('showWarnings', warnBox.checked);
        if (warnBox.checked && forecastVisible && !lastAlerts) loadForecast();   // nothing fetched while it was off
        else renderWarnings(lastAlerts && lastAlerts.json);
    });

    // Restore panel state
    if (forecastVisible) {
        document.getElementById('forecastPanel').style.display = 'block';
        document.body.classList.add('fc-open');
        document.getElementById('forecastToggleBtn').classList.add('active');
        resolveAutoCity();
        loadForecast();
        requestDevicePosition();
        syncPanelWithCards();
    }
}
