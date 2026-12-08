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

const baseMaps = {
    "street": streetLayer,
    "satellite": satelliteLayer,
    "dark": darkLayer
};

// Add only the correct initial base map (never add multiple)
let currentMapType = urlParams.map || 'street';
if (!baseMaps[currentMapType]) currentMapType = 'street';
baseMaps[currentMapType].addTo(map);
