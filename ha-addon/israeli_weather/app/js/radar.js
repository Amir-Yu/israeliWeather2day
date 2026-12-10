// Radar sources: shared radar state, API urls, the nowcast instance, image bounds and clock offsets;
// fetching RainViewer / IMS frames and turning them into map layers and one combined timeline.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// Radar state
let rainviewerLayers = [];
let imsLayers = [];
let imsCompositeLayers = [];
let currentTimestamp = 0;
let isPlaying = false;
let animationInterval = null;
let autoRefreshInterval = null;
let lastRadarFetch = 0;          // wall-clock ms of the last successful radar fetch
let radarRefreshInFlight = null; // the running refreshRadar() promise, so calls don't overlap
let animationPosition = 0;
let rainviewerOpacity = 0.7;
let imsOpacity = 0.7;
let imsCompositeOpacity = 0.7;
let animationSpeed = 500;
let userMarker = null;
let rainviewerEnabled = true;
let imsEnabled = false;
let imsCompositeEnabled = false;
let rainviewerData = null;
let imsData = null;
let rangeCircles = [];
let showRangeCircles = false;
let showMapScale = false;
let colorScheme = 2; // Default to "TITAN" (most visible for light rain)
let timeline = []; // Global timeline for all radar frames

// Satellite (RainViewer infrared)
let satelliteLayers = [];
let satelliteEnabled = false;
let satelliteOpacity = 0.6;

// OpenWeatherMap static overlays
let owmPrecipLayer = null;
let owmCloudLayer = null;
let owmPrecipEnabled = false;
let owmCloudEnabled = false;
let owmOpacity = 0.5;

// API endpoints
const RAINVIEWER_API = 'https://api.rainviewer.com/public/weather-maps.json';
const IMS_RADAR_API = 'proxy-ims/en/radar_satellite/1';
const IMS_FORECAST_API = 'proxy-ims/en/forecast_data/';
// OpenWeatherMap tiles go through the server (proxy-owm/…), which adds the API key,
// so the key never reaches the browser. config.json says whether one is set.

// Rain nowcast, rain text, radar bounds and IMS time parsing: nowcast.js (shared with the HA add-on).
const NC = createNowcast({ imsBase: 'proxy-ims', loadGrid: url => ncLoadGrid(url) });
const { imsRadarBounds, parseIMSDateTime, fetchRainSlots, describeRain, listDryBreaks,
        ncGridFromRGBA, hhmm, NC_SIZE, RAIN_BAR_MINUTES } = NC;

// IMS publishes [[29.4373462909, 31.9347389087], [34.5078463729, 37.8574239563]] for the composite,
// but in those bounds the composite sits ~2.8 km south of the single radar (IMSRadar).
// Measured 2026-12-06 by matching rain areas in 5 frame pairs (composite T vs IMSRadar T+5 min):
// north offset +0.020…+0.030° (median +0.025°), east offset ±0.01° → shift north only.
const IMS_COMPOSITE_LAT_FIX = 0.025;
const imsCompositeBounds = [[29.4373462909 + IMS_COMPOSITE_LAT_FIX, 31.9347389087],
                            [34.5078463729 + IMS_COMPOSITE_LAT_FIX, 37.8574239563]];

// The three sources stamp their frames differently. Matching rain areas against
// IMSRadar (measured 2026-12-06, rain moving east at ~6 km / 10 min) showed that:
//   composite labelled T     ≈ IMSRadar labelled T + 5 min
//   RainViewer labelled T    ≈ IMSRadar labelled T - 10 min
// Frames are paired on this common "IMSRadar clock", so moving rain lines up.
// (Displayed times are unchanged: each source's own label.)
const CLOCK_OFFSET_S = { ims: 0, imsComposite: 300, rainviewer: -600 };
let imsBounds = [imsRadarBounds[0].slice(), imsRadarBounds[1].slice()]; // mutable copy for calibration panel

const AUTO_REFRESH_INTERVAL = 5 * 60 * 1000; // 5 minutes

// Fetch RainViewer data
async function fetchRainViewerData() {
    try {
        // Timeout: a hung request would otherwise block every later refresh
        const response = await fetch(RAINVIEWER_API, { signal: AbortSignal.timeout(20000) });
        const data = await response.json();
        return { type: 'rainviewer', data };
    } catch (error) {
        console.error('Error fetching RainViewer data:', error);
        return null;
    }
}

// Fetch IMS radar data from ims.gov.il/en/radar_satellite/1
async function fetchIMSData() {
    try {
        const response = await fetch(IMS_RADAR_API, { signal: AbortSignal.timeout(20000) });
        const json = await response.json();
        const types = json.data.types;
        return {
            type: 'ims',
            radar:     types.IMSRadar || [],
            composite: types.radar    || [],
            satellite: types.satellite || {},   // { IR:[…], NATURAL:[…], DUST:[…], FOG:[…] }
        };
    } catch (error) {
        console.error('IMS radar API fetch failed:', error);
        return null;
    }
}

// 1×1 transparent PNG — used as errorTileUrl so missing/empty tiles are silent
// Add RainViewer layers
function addRainViewerLayers(data) {
    // The tile host comes from a third-party API: only ever use an https URL
    if (typeof data.host !== 'string' || !/^https:\/\/[\w.-]+$/.test(data.host)) {
        console.warn('RainViewer: unexpected tile host, skipped');
        return;
    }
    rainviewerLayers.forEach(layer => map.removeLayer(layer));
    rainviewerLayers = [];

    rainviewerData = data;
    const pastFrames = data.radar.past;

    pastFrames.forEach((frame) => {
        const layer = L.tileLayer(
            data.host + frame.path + `/256/{z}/{x}/{y}/${colorScheme}/1_1.png`,
            { tileSize: 256, opacity: 0, zIndex: 200, maxNativeZoom: 7, maxZoom: 19 }
        );
        layer.timestamp = frame.time;
        layer.isForecast = false;
        layer.source = 'rainviewer';
        rainviewerLayers.push(layer);
        map.addLayer(layer);
    });

    if (data.radar.nowcast) {
        data.radar.nowcast.forEach((frame) => {
            const layer = L.tileLayer(
                data.host + frame.path + `/256/{z}/{x}/{y}/${colorScheme}/1_1.png`,
                { tileSize: 256, opacity: 0, zIndex: 200, maxNativeZoom: 7, maxZoom: 19 }
            );
            layer.timestamp = frame.time;
            layer.isForecast = true;
            layer.source = 'rainviewer';
            rainviewerLayers.push(layer);
            map.addLayer(layer);
        });
    }

    // Also load satellite infrared if available in the same response
    if (data.satellite?.infrared?.length > 0) {
        addSatelliteLayers(data.satellite.infrared, data.host);
    }
}

// Over the add-on's OWM call cap, the server answers with a 1×1 empty PNG, and
// a failed upstream call is a 502. Leaflet counts both as done and never asks
// again, so parts of the layer stayed blank after a zoom or pan. Reload such
// tiles later, while they are still on the map.
const OWM_RETRY_MS = 20000;
function retryEmptyOwmTiles(layer) {
    const retry = (e) => {
        const img = e.tile;
        setTimeout(() => {
            if (!img.isConnected || !map.hasLayer(layer)) return;  // panned/zoomed away
            img.style.display = '';
            img.src = layer.getTileUrl(e.coords) + '?retry=' + Date.now();
        }, OWM_RETRY_MS + Math.random() * 10000);
    };
    layer.on('tileload', (e) => {
        if (e.tile.naturalWidth === 1) retry(e);  // real OWM tiles are 256×256
    });
    layer.on('tileerror', retry);
}

// OWM's cloud and precipitation fields are coarse, so above zoom 7 Leaflet
// scales up the zoom-7 tiles instead of asking for new ones. Zooming in and out
// then reuses the same few cached tiles instead of spending API calls (and
// hitting the cap) on every zoom level.
const OWM_MAX_NATIVE_ZOOM = 7;

function initOWMLayers() {
    const base = 'proxy-owm';
    if (owmPrecipLayer) map.removeLayer(owmPrecipLayer);
    if (owmCloudLayer) map.removeLayer(owmCloudLayer);
    owmPrecipLayer = L.tileLayer(`${base}/precipitation_new/{z}/{x}/{y}.png`,
        { opacity: owmOpacity, zIndex: 180, maxNativeZoom: OWM_MAX_NATIVE_ZOOM, maxZoom: 19 });
    owmCloudLayer = L.tileLayer(`${base}/clouds_new/{z}/{x}/{y}.png`,
        { opacity: owmOpacity, zIndex: 160, maxNativeZoom: OWM_MAX_NATIVE_ZOOM, maxZoom: 19 });
    retryEmptyOwmTiles(owmPrecipLayer);
    retryEmptyOwmTiles(owmCloudLayer);
    if (owmPrecipEnabled) map.addLayer(owmPrecipLayer);
    if (owmCloudEnabled) map.addLayer(owmCloudLayer);
}

function addSatelliteLayers(frames, host) {
    satelliteLayers.forEach(l => map.removeLayer(l));
    satelliteLayers = [];
    frames.forEach((frame) => {
        const layer = L.tileLayer(
            host + frame.path + `/256/{z}/{x}/{y}/0/1_1.png`,
            { tileSize: 256, opacity: 0, zIndex: 150, maxNativeZoom: 7, maxZoom: 19 }
        );
        layer.timestamp = frame.time;
        layer.source = 'satellite';
        satelliteLayers.push(layer);
        map.addLayer(layer);
    });
}

// Add IMS single-radar (IMSRadar) layers
function addIMSLayers(items) {
    imsLayers.forEach(layer => map.removeLayer(layer));
    imsLayers = [];
    items.forEach(item => {
        const imageUrl = 'proxy-ims' + item.file_name;
        const layer = L.imageOverlay(imageUrl, imsBounds, {
            opacity: 0, zIndex: 250, className: 'radar-layer'
        });
        layer.timestamp = parseIMSDateTime(item.forecast_time);
        layer.isForecast = false;
        layer.source = 'ims';
        imsLayers.push(layer);
        map.addLayer(layer);
    });
}

// Add IMS composite radar layers
function addIMSCompositeLayers(items) {
    imsCompositeLayers.forEach(layer => map.removeLayer(layer));
    imsCompositeLayers = [];
    items.forEach(item => {
        const imageUrl = 'proxy-ims' + item.file_name;
        const layer = L.imageOverlay(imageUrl, imsCompositeBounds, {
            opacity: 0, zIndex: 245, className: 'radar-layer'
        });
        layer.timestamp = parseIMSDateTime(item.forecast_time);
        layer.isForecast = false;
        layer.source = 'imsComposite';
        imsCompositeLayers.push(layer);
        map.addLayer(layer);
    });
}

// Helper: find nearest layer entry at or before a timestamp
// `timestamp` is on the IMSRadar clock; each layer's own label is converted with CLOCK_OFFSET_S
function nearestLayer(layers, timestamp) {
    let best = null, bestDiff = Infinity;
    layers.forEach((layer, index) => {
        const diff = Math.abs(layer.timestamp + (CLOCK_OFFSET_S[layer.source] || 0) - timestamp);
        if (diff < bestDiff) { best = { layer, index }; bestDiff = diff; }
    });
    return best;
}

// Get combined timeline (merge all sources by timestamp)
function getCombinedTimeline() {
    const rvReady   = rainviewerEnabled && rainviewerLayers.length > 0;
    const imsReady  = imsEnabled && imsLayers.length > 0;
    const compReady = imsCompositeEnabled && imsCompositeLayers.length > 0;
    const satReady  = satelliteEnabled && satelliteLayers.length > 0;

    // Collect all unique timestamps from IMS layers (primary clock)
    const primaryLayers = imsReady ? imsLayers : (compReady ? imsCompositeLayers : null);

    if (primaryLayers) {
        return primaryLayers.map((primaryLayer, primaryIndex) => {
            const ts = primaryLayer.timestamp;
            const clock = ts + (CLOCK_OFFSET_S[primaryLayer.source] || 0); // IMSRadar clock
            return {
                timestamp: ts,
                rainviewer:   rvReady   ? nearestLayer(rainviewerLayers, clock)   : null,
                ims:          imsReady  ? { layer: primaryLayer, index: primaryIndex } : null,
                imsComposite: compReady ? nearestLayer(imsCompositeLayers, clock) : null,
                satellite:    satReady  ? nearestLayer(satelliteLayers, ts)       : null,
                isForecast: false
            };
        }).sort((a, b) => a.timestamp - b.timestamp);
    }

    // RainViewer-only fallback
    const timelineMap = new Map();
    if (rvReady) {
        rainviewerLayers.forEach((layer, index) => {
            timelineMap.set(layer.timestamp, {
                timestamp: layer.timestamp,
                rainviewer: { layer, index },
                ims: null,
                imsComposite: null,
                satellite: satReady ? nearestLayer(satelliteLayers, layer.timestamp) : null,
                isForecast: layer.isForecast
            });
        });
    }
    return Array.from(timelineMap.values()).sort((a, b) => a.timestamp - b.timestamp);
}

// Fetch and display radar data
async function fetchRadarData() {
    try {
        showLoading(true);

        const needIMS = imsEnabled || imsCompositeEnabled;
        const results = await Promise.all([
            rainviewerEnabled ? fetchRainViewerData() : Promise.resolve(null),
            needIMS           ? fetchIMSData()        : Promise.resolve(null),
        ]);

        if (results[0]) {
            addRainViewerLayers(results[0].data);
        }

        if (results[1]) {
            if (imsEnabled)          addIMSLayers(results[1].radar);
            if (imsCompositeEnabled) addIMSCompositeLayers(results[1].composite);
        }

        if (results.some(Boolean)) lastRadarFetch = Date.now();

        timeline = getCombinedTimeline();
        if (timeline.length > 0) {
            createFrameIndicators(timeline);
            // Start at most recent non-forecast frame
            animationPosition = timeline.length - 1;
            for (let i = timeline.length - 1; i >= 0; i--) {
                if (!timeline[i].isForecast) { animationPosition = i; break; }
            }
            showFrame(animationPosition, timeline);
        }

        return timeline;
    } catch (error) {
        console.error('Error fetching radar data:', error);
        showError('Failed to load radar data');
        return null;
    } finally {
        showLoading(false);
    }
}
