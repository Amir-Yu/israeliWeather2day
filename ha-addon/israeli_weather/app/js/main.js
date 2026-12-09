// Start-up. Runs after every other script has loaded: an async step can finish between two
// script files, so nothing may start before all of them are in place. Order as before the split:
// radar first, then the forecast card, then the satellite viewer.
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

// Initialize
async function initRadarApp() {
    // Read URL params for layer state (URL takes precedence)
    const params = new URLSearchParams(window.location.search);

    // Restore settings from localStorage with fallbacks
    const savedRainviewer        = store.getItem('rainviewerEnabled');
    const savedIMS               = store.getItem('imsEnabled');
    const savedIMSComposite      = store.getItem('imsCompositeEnabled');
    const savedMapType           = store.getItem('mapType') || 'street';
    const savedRainviewerOpacity = store.getItem('rainviewerOpacity') || '70';
    const savedIMSOpacity        = store.getItem('imsOpacity') || '70';
    const savedIMSCompositeOpacity = store.getItem('imsCompositeOpacity') || '70';
    const savedSpeed             = store.getItem('animationSpeed') || '3';
    const savedAutoRefresh       = store.getItem('autoRefresh');
    const savedIsPlaying         = store.getItem('isPlaying');

    // Layer states: URL params override localStorage
    rainviewerEnabled    = params.has('rv')   ? params.get('rv') !== '0'  : (savedRainviewer   === null ? true  : savedRainviewer   === 'true');
    imsEnabled           = params.has('ims')  ? params.get('ims') === '1' : (savedIMS          === null ? false : savedIMS          === 'true');
    imsCompositeEnabled  = params.has('comp') ? params.get('comp') === '1': (savedIMSComposite === null ? false : savedIMSComposite === 'true');

    // Map type
    const mapType = params.get('map') || savedMapType;
    if (mapType === 'auto' || baseMaps[mapType]) {
        switchMapType(mapType);
    }

    // Restore opacity values
    rainviewerOpacity    = parseInt(savedRainviewerOpacity) / 100;
    imsOpacity           = parseInt(savedIMSOpacity) / 100;
    imsCompositeOpacity  = parseInt(savedIMSCompositeOpacity) / 100;
    document.getElementById('opacityRainviewer').value = savedRainviewerOpacity;
    document.getElementById('opacityIMS').value = savedIMSOpacity;
    document.getElementById('opacityIMSComposite').value = savedIMSCompositeOpacity;
    document.getElementById('opacityRainviewerValue').textContent = savedRainviewerOpacity + '%';
    document.getElementById('opacityIMSValue').textContent = savedIMSOpacity + '%';
    document.getElementById('opacityIMSCompositeValue').textContent = savedIMSCompositeOpacity + '%';

    // Restore speed
    const speedValue = parseInt(savedSpeed);
    document.getElementById('speedSlider').value = speedValue;
    updateSpeed(speedValue);

    // Restore auto-refresh preference
    const autoRefresh = savedAutoRefresh === null ? true : savedAutoRefresh === 'true';
    document.getElementById('autoRefresh').checked = autoRefresh;

    // Restore range circles and map scale preferences
    const savedRangeCircles = store.getItem('showRangeCircles');
    const savedMapScale = store.getItem('showMapScale');
    const savedColorScheme = store.getItem('colorScheme') || '2';
    showRangeCircles = savedRangeCircles === 'true';
    showMapScale = savedMapScale === 'true';
    colorScheme = parseInt(savedColorScheme);
    document.getElementById('showRangeCircles').checked = showRangeCircles;
    document.getElementById('showMapScale').checked = showMapScale;
    document.getElementById('colorScheme').value = savedColorScheme;
    updateLegend(colorScheme);

    // Set checkbox states
    document.getElementById('checkRainviewer').checked = rainviewerEnabled;
    document.getElementById('checkIMS').checked = imsEnabled;
    document.getElementById('checkIMSComposite').checked = imsCompositeEnabled;
    document.getElementById('toggleRainviewer').classList.toggle('active', rainviewerEnabled);
    document.getElementById('toggleIMS').classList.toggle('active', imsEnabled);
    document.getElementById('toggleIMSComposite').classList.toggle('active', imsCompositeEnabled);
    document.getElementById('sliderRainviewer').style.display = rainviewerEnabled ? 'block' : 'none';
    document.getElementById('sliderIMS').style.display = imsEnabled ? 'block' : 'none';
    document.getElementById('sliderIMSComposite').style.display = imsCompositeEnabled ? 'block' : 'none';
    document.getElementById('imsCalibration').style.display = (imsEnabled && calMode) ? 'block' : 'none';

    // Restore OWM state
    const savedOwmPrecip = store.getItem('owmPrecipEnabled') === 'true';
    const savedOwmCloud = store.getItem('owmCloudEnabled') === 'true';
    const savedOwmOpacity = store.getItem('owmOpacity') || '50';
    owmOpacity = parseInt(savedOwmOpacity) / 100;
    document.getElementById('opacityOWM').value = savedOwmOpacity;
    document.getElementById('opacityOWMValue').textContent = savedOwmOpacity + '%';
    fetch('config.json').then(r => r.ok ? r.json() : {}).catch(() => ({})).then(cfg => {
    if (cfg.owm) {
        owmPrecipEnabled = savedOwmPrecip;
        owmCloudEnabled = savedOwmCloud;
        initOWMLayers();
        document.getElementById('checkOWMPrecip').checked = owmPrecipEnabled;
        document.getElementById('checkOWMCloud').checked = owmCloudEnabled;
        document.getElementById('toggleOWMPrecip').classList.toggle('active', owmPrecipEnabled);
        document.getElementById('toggleOWMCloud').classList.toggle('active', owmCloudEnabled);
        document.getElementById('sliderOWM').style.display = (owmPrecipEnabled || owmCloudEnabled) ? 'block' : 'none';
    } else {
        document.getElementById('owmToggles').style.display = 'none';
        document.getElementById('owmNoKey').style.display = 'block';
    }
    });

    // Initialize theme
    applyTheme(currentTheme);
    document.querySelectorAll('.theme-buttons .map-type-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === currentTheme);
    });

    // Auto-collapse controls panel on mobile
    const panelParam = flagParam('panel');
    if (panelParam !== null) {
        setControlsCollapsed(!panelParam, false);      // explicit ?panel= wins
    } else if (window.innerWidth <= 768) {
        setControlsCollapsed(true, false);
    } else if (store.getItem('controlsCollapsed') === 'true') {
        setControlsCollapsed(true, false);
    }
    updateSectionMeta();

    await refreshRadar();
    setupAutoRefresh();

    // Apply range circles and map scale after map is ready
    if (showRangeCircles) toggleRangeCircles(true);
    if (showMapScale) toggleMapScale(true);

    // Restore play/pause state after 1 second
    setTimeout(() => {
        const timeline = getCombinedTimeline();
        const shouldPlay = savedIsPlaying === null ? true : savedIsPlaying === 'true';
        const nowBtn = document.getElementById('nowBtn');

        if (!isPlaying && timeline.length > 0 && shouldPlay) {
            toggleAnimation();
        } else if (!shouldPlay) {
            nowBtn.disabled = false;     // "Jump to latest" is usable while paused
        }
    }, 1000);
}

initRadarApp();
initForecastUI();
initSatViewer();
