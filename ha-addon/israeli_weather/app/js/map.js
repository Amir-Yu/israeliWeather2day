// The Leaflet map and its base layers (street / satellite / dark).
// Classic script: shares one global scope with the other js/*.js files (see the load order in the HTML).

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

// Credit for the radar, forecasts and warnings the page shows (IMS's terms ask for the source to be named)
map.attributionControl.addAttribution('Radar &amp; forecasts: <a href="https://ims.gov.il" target="_blank" rel="noopener">Israel Meteorological Service</a>. IMS is not liable for this information and is not a party to its publication');

// Is the sun up at this place and time? Low-precision solar position (good to a minute or two),
// compared against official sunrise/sunset altitude (-0.833°). Works for polar day/night too.
function isDaylight(lat, lng, date) {
    const rad = Math.PI / 180;
    const d = date.getTime() / 86400000 - 10957.5;            // days since J2000.0 (2000-01-01 12:00 UTC)
    const g = (357.529 + 0.98560028 * d) * rad;                // mean anomaly
    const q = 280.459 + 0.98564736 * d;                        // mean longitude
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;   // ecliptic longitude
    const e = (23.439 - 0.00000036 * d) * rad;                 // obliquity
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const gmst = (18.697374558 + 24.06570982441908 * d) * 15;  // degrees
    const ha = (gmst + lng) * rad - ra;                        // local hour angle
    const sinAlt = Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha);
    return sinAlt > Math.sin(-0.833 * rad);
}

// The tile layer to show for a map choice: 'auto' is street by day, dark from sunset to sunrise.
function resolveMapType(type, lat, lng, date) {
    if (type === 'auto') return isDaylight(lat, lng, date) ? 'street' : 'dark';
    return ['street', 'satellite', 'dark'].includes(type) ? type : 'street';
}

const baseMaps = {
    "street": streetLayer,
    "satellite": satelliteLayer,
    "dark": darkLayer
};

// Add only the correct initial base map (never add multiple)
// currentMapType is the user's choice ('auto' included); shownMapType is the layer actually on the map.
// The URL wins, then the saved choice, so a saved Auto/Dark doesn't flash street tiles first.
let currentMapType = pageParams.get('map') || store.getItem('mapType') || 'street';
if (currentMapType !== 'auto' && !baseMaps[currentMapType]) currentMapType = 'street';
let shownMapType = resolveMapType(currentMapType, initialCenter[0], initialCenter[1], new Date());
baseMaps[shownMapType].addTo(map);
