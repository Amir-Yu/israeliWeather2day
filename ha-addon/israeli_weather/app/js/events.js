// Event wiring: buttons, sliders, checkboxes, IMS bounds calibration, timeline scrubbing,
// keyboard shortcuts, swipe, embed scroll-zoom and map events.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// Event listeners
document.getElementById('tlPlayBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleAnimation(); });
document.getElementById('nowBtn').addEventListener('click', jumpToNow);
document.getElementById('refreshBtn').addEventListener('click', refreshRadar);
document.getElementById('locateBtn').addEventListener('click', getUserLocation);
document.getElementById('autoRefresh').addEventListener('change', setupAutoRefresh);
document.getElementById('showRangeCircles').addEventListener('change', (e) => toggleRangeCircles(e.target.checked));
document.getElementById('showMapScale').addEventListener('change', (e) => toggleMapScale(e.target.checked));
document.getElementById('colorScheme').addEventListener('change', (e) => updateColorScheme(e.target.value));
document.getElementById('opacityRainviewer').addEventListener('input', (e) => updateRainviewerOpacity(e.target.value));
document.getElementById('opacityIMS').addEventListener('input', (e) => updateIMSOpacity(e.target.value));
document.getElementById('speedSlider').addEventListener('input', (e) => updateSpeed(e.target.value));
document.getElementById('controlsToggle').addEventListener('click', toggleControls);

// Radar layer toggles
document.getElementById('checkRainviewer').addEventListener('change', (e) => {
    toggleRadarLayer('rainviewer', e.target.checked);
});
document.getElementById('checkIMS').addEventListener('change', (e) => {
    toggleRadarLayer('ims', e.target.checked);
});
document.getElementById('checkIMSComposite').addEventListener('change', (e) => {
    toggleRadarLayer('imsComposite', e.target.checked);
});
document.getElementById('opacityIMSComposite').addEventListener('input', (e) => updateIMSCompositeOpacity(e.target.value));
// OWM
document.getElementById('checkOWMPrecip').addEventListener('change', (e) => {
    owmPrecipEnabled = e.target.checked;
    store.setItem('owmPrecipEnabled', owmPrecipEnabled);
    document.getElementById('toggleOWMPrecip').classList.toggle('active', owmPrecipEnabled);
    if (owmPrecipLayer) {
        owmPrecipEnabled ? map.addLayer(owmPrecipLayer) : map.removeLayer(owmPrecipLayer);
    }
    document.getElementById('sliderOWM').style.display = (owmPrecipEnabled || owmCloudEnabled) ? 'block' : 'none';
});
document.getElementById('checkOWMCloud').addEventListener('change', (e) => {
    owmCloudEnabled = e.target.checked;
    store.setItem('owmCloudEnabled', owmCloudEnabled);
    document.getElementById('toggleOWMCloud').classList.toggle('active', owmCloudEnabled);
    if (owmCloudLayer) {
        owmCloudEnabled ? map.addLayer(owmCloudLayer) : map.removeLayer(owmCloudLayer);
    }
    document.getElementById('sliderOWM').style.display = (owmPrecipEnabled || owmCloudEnabled) ? 'block' : 'none';
});
document.getElementById('opacityOWM').addEventListener('input', (e) => {
    owmOpacity = e.target.value / 100;
    store.setItem('owmOpacity', e.target.value);
    document.getElementById('opacityOWMValue').textContent = e.target.value + '%';
    if (owmPrecipLayer) owmPrecipLayer.setOpacity(owmOpacity);
    if (owmCloudLayer) owmCloudLayer.setOpacity(owmOpacity);
});

// IMS Bounds Calibration
function updateIMSBounds() {
    const s = parseFloat(document.getElementById('calSouth').value);
    const n = parseFloat(document.getElementById('calNorth').value);
    const w = parseFloat(document.getElementById('calWest').value);
    const e2 = parseFloat(document.getElementById('calEast').value);
    document.getElementById('calSouthVal').textContent = s.toFixed(2);
    document.getElementById('calNorthVal').textContent = n.toFixed(2);
    document.getElementById('calWestVal').textContent = w.toFixed(2);
    document.getElementById('calEastVal').textContent = e2.toFixed(2);
    imsBounds = [[s, w], [n, e2]];
    imsLayers.forEach(layer => layer.setBounds(imsBounds));
}
['calSouth', 'calNorth', 'calWest', 'calEast'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateIMSBounds);
});
document.getElementById('calCopy').addEventListener('click', () => {
    const s = parseFloat(document.getElementById('calSouth').value).toFixed(6);
    const n = parseFloat(document.getElementById('calNorth').value).toFixed(6);
    const w = parseFloat(document.getElementById('calWest').value).toFixed(6);
    const e2 = parseFloat(document.getElementById('calEast').value).toFixed(6);
    const text = `[[${s}, ${w}], [${n}, ${e2}]]`;
    navigator.clipboard.writeText(text).then(() => {
        const btn = document.getElementById('calCopy');
        btn.textContent = '✓ Copied!';
        setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
    });
});
document.getElementById('calReset').addEventListener('click', () => {
    document.getElementById('calSouth').value = imsRadarBounds[0][0];
    document.getElementById('calNorth').value = imsRadarBounds[1][0];
    document.getElementById('calWest').value  = imsRadarBounds[0][1];
    document.getElementById('calEast').value  = imsRadarBounds[1][1];
    updateIMSBounds();
});

// Time display toggle
document.getElementById('timeDisplayToggle').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleTimeDisplay();
});

// Drag/tap on the segment strip to seek (nearest segment to the pointer)
(function setupScrubbing() {
    const strip = document.getElementById('frameIndicators');
    let dragging = false;
    const seek = (clientX) => {
        const tl = getCombinedTimeline();
        const dots = strip.querySelectorAll('.frame-dot');
        if (tl.length === 0 || dots.length === 0) return;
        let idx = 0, best = Infinity;
        dots.forEach(d => {
            const r = d.getBoundingClientRect();
            const dist = Math.abs(clientX - (r.left + r.width / 2));
            if (dist < best) { best = dist; idx = parseInt(d.dataset.index); }
        });
        if (idx !== animationPosition || isPlaying) {
            stopAnimation(false);
            animationPosition = idx;
            showFrame(idx, tl);
        }
    };
    strip.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        dragging = true;
        strip.setPointerCapture(e.pointerId);
        seek(e.clientX);
    });
    strip.addEventListener('pointermove', (e) => { if (dragging) seek(e.clientX); });
    ['pointerup', 'pointercancel'].forEach(t => strip.addEventListener(t, () => { dragging = false; }));
})();

// Map type buttons
document.querySelectorAll('.map-type-buttons .map-type-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        switchMapType(e.currentTarget.dataset.map);
    });
});

// Theme mode buttons
document.querySelectorAll('.theme-buttons .map-type-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        switchTheme(e.currentTarget.dataset.theme);
    });
});

// Navigation arrows
document.getElementById('prevFrame').addEventListener('click', gotoPreviousFrame);
document.getElementById('nextFrame').addEventListener('click', gotoNextFrame);

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // Let sliders, switches, selects and buttons keep their own keyboard behaviour
    if (e.target.closest('input, select, textarea, button, summary, [contenteditable]')) return;
    if (e.key === 'c' || e.key === 'C') {
        toggleControls();
    } else if (e.key === 'Escape') {
        setControlsCollapsed(true);
    } else if (e.key === 'ArrowLeft') {
        gotoPreviousFrame();
    } else if (e.key === 'ArrowRight') {
        gotoNextFrame();
    } else if (e.key === ' ') {
        e.preventDefault();
        toggleAnimation();
    }
});

// Swipe on the timeline bar to step frames. (It used to live on the map, where every
// horizontal pan also skipped a frame.) The progress bar has its own drag-to-scrub.
let touchStartX = 0;
let touchStartY = 0;
const swipeTarget = document.getElementById('timeDisplay');
swipeTarget.addEventListener('touchstart', (e) => {
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
}, { passive: true });
swipeTarget.addEventListener('touchend', (e) => {
    if (e.target.closest('#frameIndicators')) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX;
    const deltaY = e.changedTouches[0].clientY - touchStartY;
    // Only register as frame swipe if horizontal and significant
    if (Math.abs(deltaX) > 50 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
        if (deltaX > 0) {
            gotoPreviousFrame();
        } else {
            gotoNextFrame();
        }
    }
}, { passive: true });

// Embedded: don't hijack the host page's scrolling until the map is clicked
if (EMBED) {
    map.scrollWheelZoom.disable();
    map.on('click focus', () => map.scrollWheelZoom.enable());
    map.getContainer().addEventListener('mouseleave', () => map.scrollWheelZoom.disable());
}

// On small screens the panel covers most of the map — tap the map to dismiss it
map.on('click', () => {
    if (COMPACT_QUERY.matches) setControlsCollapsed(true);
});

// Update URL on map changes
map.on('moveend', updateUrl);
map.on('zoomend', updateUrl);
map.on('tileerror', (e) => { e.tile.style.display = 'none'; });
