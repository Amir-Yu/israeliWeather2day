// Panel controls: layer opacity and toggles, range circles, scale, colour scheme, speed, location,
// map type, theme, panel collapse, URL sync, legend, timeline dock.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// Update opacity
function updateRainviewerOpacity(value) {
    rainviewerOpacity = value / 100;
    store.setItem('rainviewerOpacity', value);
    const timeline = getCombinedTimeline();
    if (timeline.length > 0) {
        showFrame(animationPosition, timeline);
    }
    document.getElementById('opacityRainviewerValue').textContent = value + '%';
}

function updateIMSOpacity(value) {
    imsOpacity = value / 100;
    store.setItem('imsOpacity', value);
    const timeline = getCombinedTimeline();
    if (timeline.length > 0) showFrame(animationPosition, timeline);
    document.getElementById('opacityIMSValue').textContent = value + '%';
}

function updateIMSCompositeOpacity(value) {
    imsCompositeOpacity = value / 100;
    store.setItem('imsCompositeOpacity', value);
    const timeline = getCombinedTimeline();
    if (timeline.length > 0) showFrame(animationPosition, timeline);
    document.getElementById('opacityIMSCompositeValue').textContent = value + '%';
}

// Toggle range circles
function toggleRangeCircles(show) {
    showRangeCircles = show;
    store.setItem('showRangeCircles', show);

    // Remove existing circles
    rangeCircles.forEach(circle => map.removeLayer(circle));
    rangeCircles = [];

    if (show) {
        const center = map.getCenter();
        // Add 50km, 100km, and 200km circles
        const distances = [50000, 100000, 200000]; // meters
        const colors = ['#667eea', '#764ba2', '#45a049'];

        distances.forEach((radius, index) => {
            const circle = L.circle(center, {
                radius: radius,
                weight: 2,
                color: colors[index],
                fillOpacity: 0,
                opacity: 0.5,
                interactive: false
            }).addTo(map);
            rangeCircles.push(circle);
        });
    }
}

// Toggle map scale
let scaleControl = null;
function toggleMapScale(show) {
    showMapScale = show;
    store.setItem('showMapScale', show);

    if (scaleControl) {
        map.removeControl(scaleControl);
        scaleControl = null;
    }

    if (show) {
        scaleControl = L.control.scale({
            position: 'bottomleft',
            metric: true,
            imperial: false,
            maxWidth: 100
        }).addTo(map);
    }
}

// Update color scheme
function updateColorScheme(value) {
    colorScheme = parseInt(value);
    store.setItem('colorScheme', value);

    // Refresh RainViewer layers with new color scheme
    if (rainviewerData) {
        const currentPos = Math.min(animationPosition, timeline.length - 1);
        addRainViewerLayers(rainviewerData);
        timeline = getCombinedTimeline();
        createFrameIndicators(timeline);
        showFrame(Math.min(currentPos, timeline.length - 1), timeline);
    }
    updateLegend(colorScheme);
}

// Update animation speed
function updateSpeed(value) {
    const speeds = ['Slowest', 'Slow', 'Normal', 'Fast', 'Fastest'];
    const speedValues = [1000, 700, 500, 300, 150];
    animationSpeed = speedValues[value - 1];
    store.setItem('animationSpeed', value);
    document.getElementById('speedValue').textContent = speeds[value - 1];

    if (isPlaying) {
        toggleAnimation();
        toggleAnimation();
    }
}

// Show/hide loading
function showLoading(show) {
    const loading = document.getElementById('loading');
    loading.classList.toggle('hidden', !show);
}

// Show error
function showError(message) {
    document.getElementById('timeText').textContent = '⚠️ ' + message;
    document.getElementById('tlTags').innerHTML = '';
}

// Navigate frames
function gotoPreviousFrame() {
    const timeline = getCombinedTimeline();
    if (timeline.length === 0) return;
    stopAnimation(false);
    animationPosition = (animationPosition - 1 + timeline.length) % timeline.length;
    showFrame(animationPosition, timeline);
}

function gotoNextFrame() {
    const timeline = getCombinedTimeline();
    if (timeline.length === 0) return;
    stopAnimation(false);
    animationPosition = (animationPosition + 1) % timeline.length;
    showFrame(animationPosition, timeline);
}

// Get user location
function getUserLocation() {
    const locateBtn = document.getElementById('locateBtn');

    if (!navigator.geolocation) {
        showToast('Location is not supported by this browser');
        return;
    }

    locateBtn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="spin">
                <path d="M21 12a9 9 0 1 1-6.219-8.56"></path>
            </svg>`;
    locateBtn.disabled = true;

    navigator.geolocation.getCurrentPosition(
        (position) => {
            const lat = position.coords.latitude;
            const lng = position.coords.longitude;
            setDevicePosition(lat, lng);

            if (userMarker) {
                map.removeLayer(userMarker);
            }

            const userIcon = L.divIcon({
                className: 'user-location-marker',
                html: '<div style="background: #4CAF50; width: 20px; height: 20px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 10px rgba(0,0,0,0.5);"></div>',
                iconSize: [20, 20],
                iconAnchor: [10, 10]
            });

            userMarker = L.marker([lat, lng], { icon: userIcon })
                .addTo(map)
                .bindPopup('📍 Your Location');

            userMarker.openPopup();
            setTimeout(() => {
                if (userMarker) userMarker.closePopup();
            }, 2000);

            map.flyTo([lat, lng], 12, { duration: 1.5 });

            locateBtn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <circle cx="12" cy="12" r="3"></circle>
                    </svg>`;
            locateBtn.disabled = false;
        },
        (error) => {
            showToast('Unable to get your location');
            locateBtn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <circle cx="12" cy="12" r="3"></circle>
                    </svg>`;
            locateBtn.disabled = false;
        },
        {
            enableHighAccuracy: true,
            timeout: 10000,
            maximumAge: 0
        }
    );
}

// Toggle radar layer
async function toggleRadarLayer(source, enabled) {
    const wasPlaying = isPlaying;
    if (wasPlaying) toggleAnimation();

    // Store current timestamp to maintain position
    const currentTime = currentTimestamp;

    if (source === 'rainviewer') {
        rainviewerEnabled = enabled;
        store.setItem('rainviewerEnabled', enabled);
        document.getElementById('toggleRainviewer').classList.toggle('active', enabled);
        document.getElementById('sliderRainviewer').style.display = enabled ? 'block' : 'none';

        // Hide all RainViewer layers when disabled
        if (!enabled) {
            rainviewerLayers.forEach(layer => layer.setOpacity(0));
        }

        if (enabled && rainviewerLayers.length === 0) {
            const result = await fetchRainViewerData();
            if (result) addRainViewerLayers(result.data);
        }
    } else if (source === 'ims') {
        imsEnabled = enabled;
        store.setItem('imsEnabled', enabled);
        document.getElementById('toggleIMS').classList.toggle('active', enabled);
        document.getElementById('sliderIMS').style.display = enabled ? 'block' : 'none';
        document.getElementById('imsCalibration').style.display = (enabled && calMode) ? 'block' : 'none';

        if (!enabled) imsLayers.forEach(layer => layer.setOpacity(0));
        if (enabled && imsLayers.length === 0) {
            const result = await fetchIMSData();
            if (result) addIMSLayers(result.radar);
        }
    } else if (source === 'imsComposite') {
        imsCompositeEnabled = enabled;
        store.setItem('imsCompositeEnabled', enabled);
        document.getElementById('toggleIMSComposite').classList.toggle('active', enabled);
        document.getElementById('sliderIMSComposite').style.display = enabled ? 'block' : 'none';
        if (!enabled) imsCompositeLayers.forEach(layer => layer.setOpacity(0));
        if (enabled && imsCompositeLayers.length === 0) {
            const result = await fetchIMSData();
            if (result) addIMSCompositeLayers(result.composite);
        }
    } else if (source === 'satellite') {
        satelliteEnabled = enabled;
        store.setItem('satelliteEnabled', enabled);
        document.getElementById('toggleSatellite').classList.toggle('active', enabled);
        document.getElementById('sliderSatellite').style.display = enabled ? 'block' : 'none';
        if (!enabled) {
            satelliteLayers.forEach(layer => layer.setOpacity(0));
        }
    }

    timeline = getCombinedTimeline();   // keep the global in sync (color-scheme rebuild etc.)
    if (timeline.length > 0) {
        createFrameIndicators(timeline);

        // Try to find the same timestamp or closest one
        let newPosition = timeline.findIndex(t => t.timestamp === currentTime);
        if (newPosition === -1) {
            // If exact timestamp not found, find closest
            newPosition = timeline.findIndex(t => t.timestamp >= currentTime);
            if (newPosition === -1) {
                newPosition = timeline.length - 1;
            }
        }
        animationPosition = newPosition;
        showFrame(animationPosition, timeline);
    } else {
        // No layers enabled - clear display
        document.getElementById('frameIndicators').innerHTML = '';
        document.getElementById('timeText').textContent = 'Enable a radar source';
        document.getElementById('tlTags').innerHTML = '';
    }

    if (wasPlaying && timeline.length > 0) toggleAnimation();
    updateUrl();
}

// Switch map type
// Put the right tile layer on the map for the current choice; re-adds tiles only when it changes.
function showBaseLayer(type) {
    const c = map.getCenter();
    const shown = resolveMapType(type, c.lat, c.lng, new Date());
    if (shown === shownMapType && map.hasLayer(baseMaps[shown])) return;
    Object.values(baseMaps).forEach(layer => map.removeLayer(layer));
    baseMaps[shown].addTo(map);
    shownMapType = shown;
}

function switchMapType(type) {
    if (type === 'auto' || baseMaps[type]) {
        showBaseLayer(type);
        currentMapType = type;
        store.setItem('mapType', type);

        document.querySelectorAll('.map-type-buttons .map-type-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.map === type);
        });

        updateUrl();
    }
}

// Auto map: follow sunrise/sunset on a page left open (and at once when a sleeping tab wakes).
function refreshAutoMap() {
    if (currentMapType === 'auto') showBaseLayer('auto');
}
setInterval(refreshAutoMap, 60000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshAutoMap();
});

// Theme mode functionality
let currentTheme = store.getItem('themeMode') || 'light';

function applyTheme(theme) {
    const body = document.body;

    // Determine actual theme (handle auto mode)
    let actualTheme = theme;
    if (theme === 'auto') {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        actualTheme = prefersDark ? 'dark' : 'light';
    }

    // Apply or remove dark-theme class
    if (actualTheme === 'dark') {
        body.classList.add('dark-theme');
    } else {
        body.classList.remove('dark-theme');
    }
}

function switchTheme(mode) {
    currentTheme = mode;
    store.setItem('themeMode', mode);

    document.querySelectorAll('.theme-buttons .map-type-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === mode);
    });

    applyTheme(mode);
}

// Listen for system theme changes in auto mode
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (currentTheme === 'auto') {
        applyTheme('auto');
    }
});

// Toggle controls panel
// When a forecast/satellite card opens we tuck the panel away, and bring it back when the
// card closes — unless the user moved the panel themselves in between.
let panelAutoCollapsed = false;
function syncPanelWithCards() {
    const panel = document.getElementById('controlsPanel');
    const cardOpen = forecastVisible || satVisible;
    if (cardOpen && !panel.classList.contains('collapsed')) {
        setControlsCollapsed(true, false);
        panelAutoCollapsed = true;
    } else if (!cardOpen && panelAutoCollapsed) {
        setControlsCollapsed(false, false);
        panelAutoCollapsed = false;
    }
}

function setControlsCollapsed(collapsed, persist = true) {
    if (persist) panelAutoCollapsed = false;   // an explicit user action
    const panel = document.getElementById('controlsPanel');
    const toggle = document.getElementById('controlsToggle');
    panel.classList.toggle('collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? 'Show panel (C)' : 'Hide panel (C)';
    // Keep hidden controls out of the Tab order
    panel.querySelector('.controls-body').inert = collapsed;
    if (persist) store.setItem('controlsCollapsed', collapsed);
}

function toggleControls() {
    const panel = document.getElementById('controlsPanel');
    setControlsCollapsed(!panel.classList.contains('collapsed'));
}

// Remember which panel sections are open
document.querySelectorAll('#controlsPanel details[data-section]').forEach(d => {
    const key = 'panelSection:' + d.dataset.section;
    const saved = store.getItem(key);
    if (saved !== null) d.open = saved === 'true';
    d.addEventListener('toggle', () => store.setItem(key, d.open));
});

// Small "N on" badges so collapsed sections still show what's active
function updateSectionMeta() {
    const count = ids => ids.filter(id => document.getElementById(id)?.checked).length;
    const layers = count(['checkRainviewer', 'checkIMS', 'checkIMSComposite']);
    const owm = count(['checkOWMPrecip', 'checkOWMCloud']);
    document.getElementById('layersMeta').textContent = layers ? `${layers} on` : 'none';
    document.getElementById('owmMeta').textContent = owm ? `${owm} on` : '';
}
document.getElementById('controlsPanel').addEventListener('change', updateSectionMeta);

// Update URL with current state
function updateUrl() {
    const center = map.getCenter();
    const zoom = map.getZoom();
    const params = new URLSearchParams(window.location.search);
    Object.entries({
        lat: center.lat.toFixed(5),
        lng: center.lng.toFixed(5),
        zoom: zoom,
        map: currentMapType,
        rv: rainviewerEnabled ? '1' : '0',
        ims: imsEnabled ? '1' : '0',
        comp: imsCompositeEnabled ? '1' : '0',
    }).forEach(([k, v]) => params.set(k, v));
    params.delete('cb');

    const newUrl = `${window.location.pathname}?${params.toString()}`;
    window.history.replaceState({}, '', newUrl);
}

// Legend colors per RainViewer color scheme (approximate)
const LEGEND_COLORS = [
    // 0: Original
    ['rgba(0,255,255,0.8)',   'rgba(0,150,255,0.8)',   'rgba(0,220,0,0.8)',   'rgba(255,255,0,0.8)',  'rgba(255,140,0,0.8)',  'rgba(255,0,0,0.8)'],
    // 1: Universal Blue
    ['rgba(190,225,255,0.8)','rgba(100,180,255,0.8)', 'rgba(0,100,255,0.8)', 'rgba(0,0,200,0.8)',   'rgba(90,0,200,0.8)',   'rgba(180,0,200,0.8)'],
    // 2: TITAN
    ['rgba(0,200,200,0.8)',  'rgba(0,0,255,0.8)',     'rgba(0,200,0,0.8)',   'rgba(255,255,0,0.8)',  'rgba(255,120,0,0.8)',  'rgba(255,0,0,0.8)'],
    // 3: The Weather Channel
    ['rgba(0,200,255,0.8)',  'rgba(0,0,255,0.8)',     'rgba(0,128,0,0.8)',   'rgba(255,200,0,0.8)',  'rgba(255,80,0,0.8)',   'rgba(200,0,0,0.8)'],
    // 4: Meteored
    ['rgba(0,255,200,0.8)',  'rgba(0,100,200,0.8)',   'rgba(50,200,50,0.8)', 'rgba(255,200,0,0.8)',  'rgba(255,100,0,0.8)',  'rgba(220,0,0,0.8)'],
    // 5: NEXRAD Level III
    ['rgba(4,233,231,0.8)',  'rgba(1,159,244,0.8)',   'rgba(3,0,244,0.8)',   'rgba(2,253,2,0.8)',    'rgba(253,253,0,0.8)',  'rgba(253,1,1,0.8)'],
    // 6: Rainbow @ SELEX-SI
    ['rgba(80,80,255,0.8)',  'rgba(0,200,255,0.8)',   'rgba(0,255,100,0.8)', 'rgba(255,255,0,0.8)',  'rgba(255,100,0,0.8)',  'rgba(255,0,0,0.8)'],
    // 7: Dark Sky
    ['rgba(100,150,255,0.8)','rgba(50,100,255,0.8)',  'rgba(0,255,150,0.8)', 'rgba(255,255,50,0.8)', 'rgba(255,150,0,0.8)', 'rgba(255,0,50,0.8)'],
];
const LEGEND_LABELS = ['Light', 'Moderate', 'Heavy', 'Very Heavy', 'Intense', 'Extreme'];

function updateLegend(scheme) {
    const container = document.getElementById('legendColors');
    if (!container) return;
    const colors = LEGEND_COLORS[scheme] || LEGEND_COLORS[0];
    const gradient = `linear-gradient(to right, ${colors.join(', ')})`;
    container.innerHTML = `
                <div style="height:12px;border-radius:4px;background:${gradient};border:1px solid rgba(0,0,0,0.15);margin-bottom:4px;"></div>
                <div style="display:flex;justify-content:space-between;font-size:10px;color:#888;">
                    ${LEGEND_LABELS.map(l => `<span>${l}</span>`).join('')}
                </div>`;
}

// Toggle time display visibility
function toggleTimeDisplay() {
    const timeDisplay = document.getElementById('timeDisplay');
    const collapsed = timeDisplay.classList.toggle('collapsed');
    document.getElementById('timeDisplayToggle').setAttribute('aria-expanded', String(!collapsed));
    updateDockHeight();
}

// Height the timeline occupies at the bottom of the screen; cards and the side panel
// use it (as --dock-h) to stay clear of it instead of hard-coded pixel offsets.
function updateDockHeight() {
    const td = document.getElementById('timeDisplay');
    const credit = document.querySelector('.leaflet-control-attribution');
    const creditH = credit ? credit.offsetHeight : 0;
    // A wrapped credit pushes the timeline up (see --credit-h); count that lift as dock height
    const lift = Math.max(0, creditH + 4 - 22);
    const visible = td.classList.contains('collapsed') ? 0 : td.offsetHeight + lift;
    document.documentElement.style.setProperty('--credit-h', creditH + 'px');
    document.documentElement.style.setProperty('--dock-h', visible + 'px');
}
const dockObserver = new ResizeObserver(updateDockHeight);
dockObserver.observe(document.getElementById('timeDisplay'));
const creditEl = document.querySelector('.leaflet-control-attribution');
if (creditEl) dockObserver.observe(creditEl);

// Same breakpoint as the compact CSS layout
const COMPACT_QUERY = window.matchMedia('(max-width: 900px), (max-height: 640px)');
