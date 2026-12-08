// IMS satellite viewer (side panel that follows the radar time slider).
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// ── IMS satellite viewer ─────────────────────────────────────────
// IMS satellite frames (Eumetsat, 600×600 JPEG, eastern Mediterranean)
// are in the satellite's own view, not the map projection, so they
// can't be an L.imageOverlay. They play in a side panel instead,
// following the radar time slider (nearest frame at or before it).
const SAT_PRODUCTS = [
    { key: 'IR',      label: 'IR' },
    { key: 'NATURAL', label: 'Natural' },
    { key: 'DUST',    label: 'Dust' },
    { key: 'FOG',     label: 'Fog' },
];
const SAT_REFRESH_MS = 10 * 60 * 1000;
let satVisible  = store.getItem('satVisible') === 'true';
let satProduct  = store.getItem('satProduct') || 'IR';
let satFrames   = {};      // product → [{ timestamp, url }], sorted by time
let satLoadedAt = 0;
let satShownUrl = null;

async function loadSatFrames(force = false) {
    if (!force && Date.now() - satLoadedAt < SAT_REFRESH_MS && Object.keys(satFrames).length) return;
    const result = await fetchIMSData();
    if (!result) {
        document.getElementById('satCaption').textContent = 'IMS satellite feed unavailable';
        return;
    }
    satFrames = {};
    for (const [product, items] of Object.entries(result.satellite)) {
        satFrames[product] = (items || [])
            .map(it => ({ timestamp: parseIMSDateTime(it.forecast_time), url: 'proxy-ims' + it.file_name }))
            .sort((a, b) => a.timestamp - b.timestamp);
    }
    satLoadedAt = Date.now();
    // Warm the browser cache so scrubbing the slider doesn't flicker
    (satFrames[satProduct] || []).forEach(f => { new Image().src = f.url; });
    updateSatViewer();
}

// Latest frame at or before `ts`; the oldest frame if `ts` predates them all
function pickSatFrame(frames, ts) {
    if (!frames.length) return null;
    if (!ts) return frames[frames.length - 1];
    let pick = frames[0];
    for (const f of frames) { if (f.timestamp <= ts) pick = f; else break; }
    return pick;
}

function updateSatViewer() {
    if (!satVisible) return;
    const frames = satFrames[satProduct] || [];
    const img = document.getElementById('satImage');
    const caption = document.getElementById('satCaption');
    const frame = pickSatFrame(frames, currentTimestamp);
    if (!frame) {
        img.removeAttribute('src');
        caption.textContent = satLoadedAt ? `No ${satProduct} frames from IMS` : 'Loading…';
        return;
    }
    if (frame.url !== satShownUrl) {
        img.src = frame.url;
        satShownUrl = frame.url;
    }
    const timeStr = new Date(frame.timestamp * 1000).toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
    });
    let lag = '';
    if (currentTimestamp) {
        const mins = Math.round((currentTimestamp - frame.timestamp) / 60);
        if (mins >= 5) {
            const h = Math.floor(mins / 60), m = mins % 60;
            lag = ` · ${h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`} before radar`;
        }
    }
    caption.textContent = `🛰️ ${timeStr}${lag}`;
}

function setSatProduct(key) {
    satProduct = key;
    store.setItem('satProduct', key);
    document.querySelectorAll('#satTabs button').forEach(b =>
        b.classList.toggle('active', b.dataset.product === key));
    (satFrames[key] || []).forEach(f => { new Image().src = f.url; });
    updateSatViewer();
}

function toggleSatPanel() {
    satVisible = !satVisible;
    if (satVisible && forecastVisible) toggleForecastPanel();
    store.setItem('satVisible', satVisible);
    document.getElementById('satPanel').style.display = satVisible ? 'block' : 'none';
    document.getElementById('satToggleBtn').classList.toggle('active', satVisible);
    document.getElementById('satToggleBtn').setAttribute('aria-pressed', String(satVisible));
    if (satVisible) { satShownUrl = null; loadSatFrames(); updateSatViewer(); }
    syncPanelWithCards();
}

function initSatViewer() {
    const tabs = document.getElementById('satTabs');
    SAT_PRODUCTS.forEach(p => {
        const b = document.createElement('button');
        b.dataset.product = p.key;
        b.textContent = p.label;
        b.addEventListener('click', () => setSatProduct(p.key));
        tabs.appendChild(b);
    });
    if (!SAT_PRODUCTS.some(p => p.key === satProduct)) satProduct = 'IR';
    setSatProduct(satProduct);

    document.getElementById('satToggleBtn').addEventListener('click', toggleSatPanel);
    document.getElementById('satClose').addEventListener('click', toggleSatPanel);
    // Refresh while open; loadSatFrames skips the fetch if the data is still fresh
    setInterval(() => { if (satVisible) loadSatFrames(); }, SAT_REFRESH_MS);
    // Keep the rain start/stop times current while the forecast card stays open (radar updates every 5 min)
    setInterval(refreshForecastIfStale, 30 * 1000);
    // Back to the tab / woke up / reconnected: catch up at once (both check staleness themselves)
    const catchUpPanels = () => {
        if (document.hidden) return;
        refreshForecastIfStale();
        if (satVisible) loadSatFrames();
    };
    document.addEventListener('visibilitychange', catchUpPanels);
    window.addEventListener('pageshow', catchUpPanels);
    window.addEventListener('online', catchUpPanels);

    if (satVisible && forecastVisible) {
        satVisible = false;               // restored both (or ?fc=1&sat=1): forecast wins
        store.setItem('satVisible', 'false');
    }
    if (satVisible) {
        document.getElementById('satPanel').style.display = 'block';
        document.getElementById('satToggleBtn').classList.add('active');
        loadSatFrames();
        syncPanelWithCards();
    }
}
