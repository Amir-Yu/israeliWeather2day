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
        // fc=0|1 (forecast card), sat=0|1 (satellite viewer), timeline=0 (start collapsed).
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

        // Non-blocking message (alert() is hostile inside an embedded iframe)
        let toastTimer;
        function showToast(message) {
            const el = document.getElementById('toast');
            el.textContent = message;
            el.classList.add('visible');
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => el.classList.remove('visible'), 3500);
        }

        // Initialize map centered on Israel or URL params
        const initialCenter = (!isNaN(urlParams.lat) && !isNaN(urlParams.lng)) 
            ? [urlParams.lat, urlParams.lng] 
            : [31.5, 34.9];
        const initialZoom = !isNaN(urlParams.zoom) ? urlParams.zoom : 8;
        
        const map = L.map('map', {
            center: initialCenter,
            zoom: initialZoom,
            zoomControl: true
        });
        
        // Add base map layers
        const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap contributors',
            maxZoom: 19
        });

        const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            attribution: 'Tiles © Esri',
            maxZoom: 19
        });

        // CARTO basemaps require an API key (without one every tile reads
        // "API KEY REQUIRED"). Tile keys are always visible to the browser.
        const CARTO_KEY = 'cb1_5lou_1_60e5979b39d5f237b8fdc14d';
        const darkLayer = L.tileLayer(`https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`, {
            attribution: '© OpenStreetMap contributors © CARTO',
            subdomains: 'abcd',
            maxZoom: 19
        });

        const baseMaps = {
            "street": streetLayer,
            "satellite": satelliteLayer,
            "dark": darkLayer
        };

        // Add only the correct initial base map (never add multiple)
        let currentMapType = urlParams.map || 'street';
        if (!baseMaps[currentMapType]) currentMapType = 'street';
        baseMaps[currentMapType].addTo(map);
        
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

        // IMS official bounds from ims.gov.il source (set_satellite_radar_on_map):
        const imsRadarBounds     = [[29.4468656950938161, 31.7662931774178858], [34.5318966003582659, 37.8648132475530090]];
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

        // Parse an IMS "YYYY-MM-DD HH:MM:SS" string (Israel local time) → Unix UTC seconds
        function parseIMSDateTime(str) {
            const d = new Date(str.replace(' ', 'T') + 'Z'); // parse digits as-is (UTC)
            const month = d.getUTCMonth(); // 0-indexed
            const offsetHours = (month >= 3 && month <= 8) ? 3 : 2; // IDT Apr-Sep, IST Oct-Mar
            return Math.floor(d.getTime() / 1000) - offsetHours * 3600;
        }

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

        function initOWMLayers() {
            const base = 'proxy-owm';
            if (owmPrecipLayer) map.removeLayer(owmPrecipLayer);
            if (owmCloudLayer) map.removeLayer(owmCloudLayer);
            owmPrecipLayer = L.tileLayer(`${base}/precipitation_new/{z}/{x}/{y}.png`,
                { opacity: owmOpacity, zIndex: 180, maxZoom: 19 });
            owmCloudLayer = L.tileLayer(`${base}/clouds_new/{z}/{x}/{y}.png`,
                { opacity: owmOpacity, zIndex: 160, maxZoom: 19 });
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
            document.getElementById('timeText').innerHTML =
                `<span class="tl-time">${timeStr}</span>` + (isForecast ? '<span class="tl-badge">Forecast</span>' : '');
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
        function switchMapType(type) {
            Object.values(baseMaps).forEach(layer => map.removeLayer(layer));
            
            if (baseMaps[type]) {
                baseMaps[type].addTo(map);
                currentMapType = type;
                store.setItem('mapType', type);
                
                document.querySelectorAll('.map-type-buttons .map-type-btn').forEach(btn => {
                    btn.classList.toggle('active', btn.dataset.map === type);
                });
                
                updateUrl();
            }
        }
        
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
            const visible = td.classList.contains('collapsed') ? 0 : td.offsetHeight;
            document.documentElement.style.setProperty('--dock-h', visible + 'px');
        }
        new ResizeObserver(updateDockHeight).observe(document.getElementById('timeDisplay'));

        // Same breakpoint as the compact CSS layout
        const COMPACT_QUERY = window.matchMedia('(max-width: 900px), (max-height: 640px)');
        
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
        
        // Initialize
        (async function init() {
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
            if (baseMaps[mapType]) {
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
        })();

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

        async function fetchForecast(cityId, fetchOpts) {
            try {
                const resp = await fetch(IMS_FORECAST_API + cityId, fetchOpts);
                const json = await resp.json();
                return json.data;
            } catch (e) {
                console.error('Forecast fetch failed:', e);
                return null;
            }
        }

        function renderForecast(data) {
            if (!data) return;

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
                document.getElementById('fcWind').innerHTML       = `${current.wind_speed}<span class="fc-unit"> km/h</span> ${windDirArrow(current.wind_direction_id)}`;
                document.getElementById('fcGust').innerHTML       = `${current.gust_speed}<span class="fc-unit"> km/h</span>`;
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
                item.innerHTML = `<span class="fc-h-hour">${hourStr}</span>`
                    + `<span class="fc-h-icon" aria-hidden="true">${weatherCodeIcon(h.data.weather_code, h.hour)}</span>`
                    + `<span class="fc-h-temp">${h.data.temperature}°</span>`;
                item.setAttribute('aria-label', `${hourStr}: ${h.data.temperature} degrees`);
                strip.appendChild(item);
            });
        }

        // ── Short-term rain ──────────────────────────────────────────────
        // Slots are { time: Date, dur: minutes, mm, wet, src: 'radar' | 'model' }.
        // First hour: radar nowcast (IMS radar frames, extrapolated along their motion, 5-min slots).
        // After that: Open-Meteo model (15-min slots, no API key, CORS-enabled).
        const OPEN_METEO_API = 'https://api.open-meteo.com/v1/forecast';
        const RAIN_SLOTS = 48;           // 48 × 15 min = look 12 h ahead for start/stop times
        const RAIN_BAR_MINUTES = 6 * 60; // bars drawn for the first 6 h
        const RAIN_WET_MM = 0.1;         // model: below this a 15-min slot counts as dry (trace drizzle ignored)
        const RAIN_MIN_DRY_MIN = 30;     // a break must last ≥ 30 min to count as "stopped"

        async function fetchModelRain(lat, lon, fetchOpts) {
            try {
                const url = `${OPEN_METEO_API}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`
                    + `&minutely_15=precipitation&forecast_minutely_15=${RAIN_SLOTS}&timeformat=unixtime`;
                const resp = await fetch(url, fetchOpts);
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
        const NC_HORIZON_MIN = 60;       // radar slots cover at most this far past the latest frame (+ alignment)
        const NC_WET_FRAC = 0.3;         // share of neighbourhood with echo to call a slot wet
        // Colour → rain rate (mm/h), roughly: teal/blue light · green moderate · yellow heavy · red very heavy
        function ncRate(r, g, b) {
            if (r > 200 && g < 140) return 30;
            if (r > 150) return 12;
            if (b > g * 0.85) return 1;
            return 4;
        }

        const ncImageCache = new Map();  // url → grid (frames never change once published)
        function ncLoadGrid(url) {
            if (ncImageCache.has(url)) return ncImageCache.get(url);
            const p = new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => {
                    const c = document.createElement('canvas');
                    c.width = c.height = NC_SIZE;
                    const ctx = c.getContext('2d', { willReadFrequently: true });
                    ctx.drawImage(img, 0, 0, NC_SIZE, NC_SIZE);
                    resolve(ncGridFromRGBA(ctx.getImageData(0, 0, NC_SIZE, NC_SIZE).data));
                };
                img.onerror = () => reject(new Error('radar image failed: ' + url));
                img.src = url;
            });
            p.catch(() => ncImageCache.delete(url));
            ncImageCache.set(url, p);
            if (ncImageCache.size > 12) ncImageCache.delete(ncImageCache.keys().next().value);
            return p;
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
        const NC_BLOCK = 24;             // block size in cells (~30 km)
        const NC_BLOCK_R = 6;            // how far a block's shift may differ from the overall one (cells)
        const NC_BLOCK_MIN = 60;         // echo cells a block needs before its own shift is trusted
        const NC_BLOCK_SMOOTH = 1;       // neighbour-averaging passes over the block vectors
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
                const json = await (await fetch(IMS_RADAR_API, fetchOpts)).json();
                const items = (json.data?.types?.IMSRadar || [])
                    .map(it => ({ t: parseIMSDateTime(it.forecast_time), url: 'proxy-ims' + it.file_name }))
                    .sort((a, b) => a.t - b.t);
                if (!items.length) return null;
                const now = items[items.length - 1];
                if (Date.now() / 1000 - now.t > 30 * 60) return null;          // radar is stale
                const gridNow = await ncLoadGrid(now.url);
                // Older frame ~10–20 min back; IMS sometimes repeats an image, so skip identical ones
                let gridOld = null, tOld = 0;
                for (const it of items.slice(0, -1).reverse()) {
                    const age = (now.t - it.t) / 60;
                    if (age < 10) continue;
                    if (age > 25) break;
                    const g = await ncLoadGrid(it.url).catch(() => null);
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
                dryAll: hours => `☀️ Dry — no rain in the next ${hours} h`, goodWalk: 'Good time for a walk',
                startSoon: t => `🌦️ Rain starting soon (~${t})`, dryUntil: t => `☀️ Dry until ~${t}`,
                lasting: 'lasting', thenRain: 'then rain',
                leadAtLeast: (lead, t, mm) => `${lead} until at least ${t} · ${mm}`,
                leadUntil: (lead, t, mm) => `${lead} until ~${t} · ${mm}`,
                rainAtLeast: t => `🌧️ Rain until at least ${t}`,
                noBreak: (mm, hours) => `${mm} expected — no dry break in ${hours} h`,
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
                dryAll: hours => `☀️ יבש — אין גשם ב־${hours} השעות הקרובות`, goodWalk: 'זמן טוב לצאת',
                startSoon: t => `🌦️ גשם מתחיל בקרוב (${heAbout(t)})`, dryUntil: t => `☀️ יבש עד ${heAbout(t)}`,
                lasting: 'נמשך', thenRain: 'ואז גשם',
                leadAtLeast: (lead, t, mm) => `${lead} לפחות עד ${t} · ${mm}`,
                leadUntil: (lead, t, mm) => `${lead} עד ${heAbout(t)} · ${mm}`,
                rainAtLeast: t => `🌧️ גשם לפחות עד ${t}`,
                noBreak: (mm, hours) => `${mm} צפויים — אין הפסקה יבשה ב־${hours} השעות הקרובות`,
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
        const RAIN_BREAK_ROWS = 5;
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

        let forecastRequest = 0;
        // fresh=true (refresh button): revalidate with the servers instead of using the HTTP cache
        async function loadForecast({ fresh = false } = {}) {
            const req = ++forecastRequest;
            const fetchOpts = fresh ? { cache: 'no-cache' } : undefined;
            // Rain start/stop is for *your* spot: exact device position in auto mode, else the chosen town
            const city = forecastLocations.find(l => l.id === forecastCityId);
            const loc = forecastCityChoice === 'auto' && devicePosition
                ? { lat: devicePosition.lat, lon: devicePosition.lng } : city;
            const [data, rain] = await Promise.all([
                fetchForecast(forecastCityId, fetchOpts),
                loc ? fetchRainSlots(loc.lat, loc.lon, fetchOpts) : Promise.resolve(null),
            ]);
            if (req !== forecastRequest) return;   // a newer city was requested meanwhile
            if (data || rain) forecastLoadedAt = Date.now();
            renderForecast(data);
            renderRainNowcast(rain);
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
                    .map(l => ({ id: parseInt(l.lid), name: String(l.name).trim(), lat: parseFloat(l.lat), lon: parseFloat(l.lon), park: l.is_park === '1' }))
                    .filter(l => l.id && l.name && isFinite(l.lat) && isFinite(l.lon));
                if (list.length) forecastLocations = list;
            } catch (e) {
                console.warn('IMS locations list unavailable, using built-in cities', e);
            }
        }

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
        (function initForecastUI() {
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
            });

            // Without a device location, "nearest" follows the map as you pan
            map.on('moveend', () => {
                if (forecastVisible && !devicePosition && resolveAutoCity()) loadForecast();
            });

            document.getElementById('forecastToggleBtn').addEventListener('click', toggleForecastPanel);
            document.getElementById('fcClose').addEventListener('click', toggleForecastPanel);
            document.getElementById('fcRefresh').addEventListener('click', refreshForecast);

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
        })();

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

        (function initSatViewer() {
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
        })();
