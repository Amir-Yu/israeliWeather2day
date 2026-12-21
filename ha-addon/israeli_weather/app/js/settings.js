// Page settings: URL parameters, embed mode, the settings store (localStorage, or memory when embedded), toasts.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// Warn if served from file:// — CDNs may block tile requests without a Referer
if (window.location.protocol === 'file:') {
    console.warn('%c[Rain Radar] Opened from file:// — run: python3 ha-addon/israeli_weather/app/server.py', 'color:orange;font-weight:bold');
}

// Parse URL parameters
function getUrlParams() {
    const params = new URLSearchParams(window.location.search);
    return {
        lat: parseFloat(params.get('lat')),
        lng: parseFloat(params.get('lng')),
        zoom: parseInt(params.get('zoom')),
        map: params.get('map') || 'street',
        source: params.get('source') || 'rainviewer'
    };
}

const urlParams = getUrlParams();
const calMode = new URLSearchParams(window.location.search).has('cal');

// ── Embed mode ────────────────────────────────────────────────────
// ?embed=1 makes the page safe to drop into an <iframe> on a dashboard:
//   • settings are kept in memory only (never touch the standalone app's localStorage)
//   • scroll-wheel zoom waits for a click, so the host page can still scroll
//   • side panel starts collapsed
// Optional params (also work without embed): panel=0|1, controls=0 (no side panel),
// tools=0 (no forecast/satellite buttons), theme=light|dark|auto, play=0|1,
// fc=0|1 (forecast card), sat=0|1 (satellite viewer), warn=0|1 (IMS weather warnings in the forecast card), timeline=0 (start collapsed),
// tl=compact|stacked|row|minimal (timeline layout in short tiles), time=relative|time|date.
const pageParams = new URLSearchParams(window.location.search);
const EMBED = pageParams.has('embed') && pageParams.get('embed') !== '0';
const flagParam = (name) => pageParams.has(name) ? pageParams.get(name) !== '0' : null;

const store = (() => {
    if (!EMBED) {
        try { localStorage.setItem('__t', '1'); localStorage.removeItem('__t'); return localStorage; }
        catch (e) { /* storage blocked (e.g. third-party iframe) — fall through */ }
    }
    const mem = new Map();
    return {
        getItem: k => mem.has(k) ? mem.get(k) : null,
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: k => mem.delete(k),
    };
})();

// Seed in-memory/stored state from URL params before anything reads it
(function applyStateParams() {
    const seed = (param, key, map = v => v) => {
        const v = flagParam(param);
        if (v !== null) store.setItem(key, map(v));
    };
    seed('fc', 'forecastVisible');
    seed('sat', 'satVisible');
    seed('warn', 'showWarnings');
    seed('play', 'isPlaying');
    const city = pageParams.get('city');
    if (city && (city === 'auto' || /^\d+$/.test(city))) store.setItem('forecastCity', city);
    if (flagParam('panel') !== null) store.setItem('controlsCollapsed', !flagParam('panel'));
    else if (EMBED) store.setItem('controlsCollapsed', true);
    const theme = pageParams.get('theme');
    if (['light', 'dark', 'auto'].includes(theme)) store.setItem('themeMode', theme);
})();

if (EMBED) document.documentElement.classList.add('embed');
if (flagParam('controls') === false) document.documentElement.classList.add('no-controls');
if (flagParam('tools') === false) document.documentElement.classList.add('no-tools');
if (flagParam('timeline') === false) document.getElementById('timeDisplay').classList.add('collapsed');
// Timeline layout in small tiles, and which time label to show (see style.css)
const tlLayout = pageParams.get('tl');
document.documentElement.classList.add('tl-' + (['compact', 'stacked', 'row', 'minimal'].includes(tlLayout) ? tlLayout : 'compact'));
const timeFormat = pageParams.get('time');
if (['relative', 'time', 'date'].includes(timeFormat)) document.documentElement.classList.add('time-' + timeFormat);

// Non-blocking message (alert() is hostile inside an embedded iframe)
let toastTimer;
function showToast(message) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 3500);
}
