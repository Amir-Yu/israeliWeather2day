// Timeline and animation: frame dots, showing a frame, time display, play/pause, refresh and auto-refresh.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// Create frame indicator dots
function createFrameIndicators(timeline) {
    const container = document.getElementById('frameIndicators');
    container.innerHTML = '';

    // Evenly spaced segments: an unlabeled gap at hour changes read as missing frames
    timeline.forEach((frame, index) => {
        const dot = document.createElement('div');
        dot.className = 'frame-dot';

        const isForecast = (frame.rainviewer?.layer?.isForecast) || (frame.ims?.layer?.isForecast);
        if (isForecast) {
            dot.classList.add('forecast');
        }

        dot.dataset.index = index;
        dot.title = new Date(frame.timestamp * 1000).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
        dot.addEventListener('click', () => {
            stopAnimation(false);
            animationPosition = index;
            showFrame(index, timeline);
        });
        container.appendChild(dot);
    });
}

// Update frame indicators
function updateFrameIndicators() {
    const dots = document.querySelectorAll('.frame-dot');
    dots.forEach((dot) => {
        const i = parseInt(dot.dataset.index);
        dot.classList.toggle('active', i === animationPosition);
        dot.classList.toggle('played', i < animationPosition);
    });
}

// Show specific frame
function showFrame(index, timeline) {
    // Always hide all layers first
    rainviewerLayers.forEach(layer => layer.setOpacity(0));
    imsLayers.forEach(layer => layer.setOpacity(0));
    imsCompositeLayers.forEach(layer => layer.setOpacity(0));
    satelliteLayers.forEach(layer => layer.setOpacity(0));

    if (!timeline || timeline.length === 0) {
        document.getElementById('timeText').textContent = 'No radar data available';
        return;
    }

    animationPosition = index % timeline.length;
    const frame = timeline[animationPosition];

    // Only show a source if this frame actually has data from it
    if (rainviewerEnabled && frame.rainviewer) {
        rainviewerLayers.forEach((layer, i) => {
            if (frame.rainviewer.index === i) layer.setOpacity(rainviewerOpacity);
        });
    }

    if (imsEnabled && frame.ims) {
        imsLayers.forEach((layer, i) => {
            if (frame.ims.index === i) layer.setOpacity(imsOpacity);
        });
    }

    if (imsCompositeEnabled && frame.imsComposite) {
        imsCompositeLayers.forEach((layer, i) => {
            if (frame.imsComposite.index === i) layer.setOpacity(imsCompositeOpacity);
        });
    }

    if (satelliteEnabled && frame.satellite) {
        satelliteLayers.forEach((layer, i) => {
            if (frame.satellite.index === i) layer.setOpacity(satelliteOpacity);
        });
    }

    currentTimestamp = frame.timestamp;
    updateTimeDisplay(frame);
    updateFrameIndicators();
    updateProgressBar(timeline);
    updateSatViewer();
}

// Update progress bar
// Takes the timeline being shown: the global one can be stale (layer
// toggles build a fresh local timeline), which overshot the bar past 100%.
function updateProgressBar(tl) {
    if (!tl || tl.length === 0) return;

    const progress = Math.min(100, ((animationPosition + 1) / tl.length) * 100);
    const progressBar = document.getElementById('progressBar');
    if (progressBar) {
        progressBar.style.width = `${progress}%`;
    }
}

// Frame time relative to now, for small tiles: "Now" (within 5 min), "−10 min", "+20 min", "−1 h 20 min".
function relativeTimeLabel(frameSec, nowMs = Date.now()) {
    const min = Math.round((frameSec * 1000 - nowMs) / 60000);
    if (Math.abs(min) <= 5) return 'Now';
    const sign = min < 0 ? '\u2212' : '+';
    const a = Math.abs(min), h = Math.floor(a / 60), m = a % 60;
    return sign + (h ? `${h} h` + (m ? ` ${m} min` : '') : `${m} min`);
}

// Keep the relative label true while the timeline sits paused on one frame
setInterval(() => {
    const rel = document.querySelector('#timeText .tl-rel');
    if (rel && currentTimestamp) rel.textContent = relativeTimeLabel(currentTimestamp);
}, 60000);

// Update time display
function updateTimeDisplay(frame) {
    const date = new Date(currentTimestamp * 1000);
    const timeStr = date.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });

    const clockStr = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

    // Build source indicators
    const rvVisible   = (frame.rainviewer && rainviewerEnabled);
    const imsVisible  = (frame.ims && imsEnabled);
    const compVisible = (frame.imsComposite && imsCompositeEnabled);

    // Layer tags get their own line — only the sources actually drawn in this frame
    const tags = [
        rvVisible   && '<span class="source-indicator source-rainviewer" title="RainViewer">RainViewer</span>',
        imsVisible  && '<span class="source-indicator source-ims" title="IMS radar">IMS</span>',
        compVisible && '<span class="source-indicator source-ims" title="IMS composite">IMS composite</span>',
    ].filter(Boolean);
    document.getElementById('tlTags').innerHTML = tags.join('');

    const isForecast = frame.rainviewer?.layer?.isForecast || frame.ims?.layer?.isForecast;
    // All three labels are rendered; CSS picks one (?time=, else relative in tiles, the date elsewhere)
    const timeText = document.getElementById('timeText');
    timeText.innerHTML =
        `<span class="tl-time">${timeStr}</span><span class="tl-clock">${clockStr}</span>`
        + `<span class="tl-rel">${relativeTimeLabel(currentTimestamp)}</span>`
        + (isForecast ? '<span class="tl-badge">Forecast</span>' : '');
    timeText.title = timeStr;
    document.getElementById('timeDisplay').classList.toggle('is-forecast', !!isForecast);
    updateNavigationArrows();
}

// Update navigation arrows visibility
function updateNavigationArrows() {
    const prevArrow = document.getElementById('prevFrame');
    const nextArrow = document.getElementById('nextFrame');

    const hasFrames = getCombinedTimeline().length > 0;
    prevArrow.classList.toggle('hidden', !hasFrames);
    nextArrow.classList.toggle('hidden', !hasFrames);
}

// Schedule next animation frame (setTimeout-based for variable delays)
function scheduleNextFrame(tl) {
    const nextPos = (animationPosition + 1) % tl.length;
    // Linger on the last frame before looping back to the start
    const atEnd = animationPosition === tl.length - 1;
    const delay = atEnd ? Math.max(animationSpeed * 2, 1200) : animationSpeed;
    animationInterval = setTimeout(() => {
        if (!isPlaying) return;
        animationPosition = nextPos;
        showFrame(animationPosition, tl);
        scheduleNextFrame(tl);
    }, delay);
}

// Play/Pause animation
const ICON_PLAY  = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
const ICON_PAUSE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>';

function syncPlayButtons() {
    ['tlPlayBtn'].forEach(id => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.innerHTML = isPlaying ? ICON_PAUSE : ICON_PLAY;
        btn.classList.toggle('active', isPlaying);
        btn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
        btn.setAttribute('aria-pressed', String(isPlaying));
    });
    // Disabled (not hidden) while playing, so the transport row never shifts
    document.getElementById('nowBtn').disabled = isPlaying;
    updateNavigationArrows();
}

// Stop playback. returnToLatest=true is the classic "stop" (jump back to newest frame);
// false keeps the current frame — used when the user steps/scrubs manually.
function stopAnimation(returnToLatest) {
    if (!isPlaying) return;
    clearTimeout(animationInterval);
    isPlaying = false;
    store.setItem('isPlaying', 'false');
    syncPlayButtons();
    if (returnToLatest) {
        const tl = getCombinedTimeline();
        if (tl.length > 0) {
            animationPosition = tl.length - 1;
            showFrame(animationPosition, tl);
        }
    }
}

function startAnimation() {
    if (isPlaying) return;
    const tl = getCombinedTimeline();
    if (tl.length === 0) return;
    isPlaying = true;
    store.setItem('isPlaying', 'true');
    syncPlayButtons();
    scheduleNextFrame(tl);
}

function toggleAnimation() {
    isPlaying ? stopAnimation(true) : startAnimation();
}

// Jump to most recent frame (excluding forecast)
function jumpToNow() {
    const timeline = getCombinedTimeline();
    if (timeline.length > 0) {
        // Find the last non-forecast frame
        let lastNonForecastIndex = timeline.length - 1;
        for (let i = timeline.length - 1; i >= 0; i--) {
            if (!timeline[i].isForecast) {
                lastNonForecastIndex = i;
                break;
            }
        }
        animationPosition = lastNonForecastIndex;
        showFrame(animationPosition, timeline);
    }
}

// Refresh radar data
function refreshRadar() {
    if (radarRefreshInFlight) return radarRefreshInFlight;
    radarRefreshInFlight = (async () => {
        const wasPlaying = isPlaying;
        if (wasPlaying) toggleAnimation();

        await fetchRadarData();

        if (wasPlaying) {
            const timeline = getCombinedTimeline();
            if (timeline.length > 0) toggleAnimation();
        }
    })().finally(() => { radarRefreshInFlight = null; });
    return radarRefreshInFlight;
}

// Refresh only when the shown data is older than AUTO_REFRESH_INTERVAL.
// Goes by wall-clock time, not timer ticks: browsers throttle or freeze timers in
// background tabs and while the computer sleeps, so a plain 5-min setInterval
// could leave the page on an hours-old frame.
function refreshRadarIfStale() {
    // No timer = auto-refresh is off, or startup hasn't finished restoring settings yet
    if (!autoRefreshInterval || document.hidden) return;
    if (Date.now() - lastRadarFetch >= AUTO_REFRESH_INTERVAL) refreshRadar();
}

// Setup auto-refresh
function setupAutoRefresh() {
    const checkbox = document.getElementById('autoRefresh');
    store.setItem('autoRefresh', checkbox.checked);

    if (autoRefreshInterval) {
        clearInterval(autoRefreshInterval);
        autoRefreshInterval = null;
    }

    if (checkbox.checked) {
        autoRefreshInterval = setInterval(refreshRadarIfStale, 30 * 1000);
        refreshRadarIfStale();   // turning it back on after a while catches up right away
    }
}
// Coming back to the tab / waking the computer / reconnecting: catch up at once
document.addEventListener('visibilitychange', refreshRadarIfStale);
window.addEventListener('pageshow', refreshRadarIfStale);
window.addEventListener('online', refreshRadarIfStale);
