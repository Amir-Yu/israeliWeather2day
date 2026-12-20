# Israeli Weather 2Day — Developer Notes

## Running

```bash
python3 ha-addon/israeli_weather/app/server.py      # run from the repo root
# Opens http://localhost:8002/index.html (the old name, rain-radar-combined-stable2.html, redirects there)
OWM_API_KEY=<your key> python3 ha-addon/israeli_weather/app/server.py   # optional: OpenWeatherMap layers (key stays server-side)
# …or put OWM_API_KEY=<your key> in a git-ignored .env in the folder you run it from (read at startup)
# OWM_RATE_LIMIT=25 (default): max OWM tile calls per minute from this server. The free key is
# blocked above 60/min across every instance using it. Tiles are cached 10 min in memory.
```
Personal deployment details (hosts etc.) live in `NOTES.local.md`, which is git-ignored.

The app has a single copy, in `ha-addon/israeli_weather/app/` (the HTML, `js/*.js`, `server.py`,
`runner/`, `tools/nowcast-core.js`). Home Assistant builds the add-on from `ha-addon/israeli_weather/` only, so that is where the
code lives. The repo root holds tests, docs and dev-only tools (`tools/nowcast-eval.js`).

### Page code (`ha-addon/israeli_weather/app/js/`)

Plain `<script>` files, no build step. They share one global scope and load in this order (see the HTML):

| File | What's in it |
|---|---|
| `nowcast.js` | Rain nowcast + rain text (no DOM; also used by the HA runner and `tools/nowcast-eval.js`) |
| `settings.js` | URL parameters, embed mode, the settings `store`, toasts |
| `map.js` | Leaflet map and base layers |
| `radar.js` | Radar state, API urls, bounds/clock offsets, fetching frames, map layers, combined timeline |
| `timeline.js` | Frame dots, showing a frame, time display, play/pause, refresh, auto-refresh |
| `controls.js` | Opacity/toggles, range circles, scale, colours, speed, location, map type, theme, panel, URL, legend |
| `events.js` | Event wiring, IMS bounds calibration, scrubbing, keyboard, swipe, map events |
| `forecast.js` | Forecast card, rain start/stop card (canvas loader for the nowcast), locations, nearest place |
| `satellite.js` | Satellite viewer |
| `main.js` | `initRadarApp()` and the start-up calls |

Styles are in `style.css` (loaded after Leaflet's CSS); the page is `index.html`.

Rules: code that runs while a file loads may only use what earlier files declare (functions are not
hoisted across files); anything that starts the app goes in `main.js`, which runs last. New files must be
added to the HTML; `server.py` serves every `js/*.js` (and nothing else from that folder).

---

## URL Parameters

| Parameter | Values | Description |
|-----------|--------|-------------|
| `lat`, `lng`, `zoom` | numbers | Initial map center & zoom |
| `map` | `street` \| `satellite` \| `dark` \| `auto` | Base map type (`auto`: street by day, dark from sunset to sunrise) |
| `ims` | `0` \| `1` | IMS layer on/off |
| `cal` | flag (no value needed) | Show IMS bounds calibration panel |

Example:
```
http://localhost:8002/index.html?cal=1
```

### UI-state parameters (work standalone and embedded)

| Parameter | Values | Description |
|-----------|--------|-------------|
| `embed` | `1` | Embed mode: settings kept in memory only (won't touch the standalone app's localStorage), scroll-wheel zoom waits for a click, side panel starts collapsed |
| `panel` | `0` \| `1` | Side panel collapsed / open (overrides the mobile auto-collapse) |
| `controls` | `0` | Remove the side panel entirely (pure viewer) |
| `tools` | `0` | Hide the Forecast / Satellite buttons and their cards |
| `theme` | `light` \| `dark` \| `auto` | UI theme |
| `play` | `0` \| `1` | Start paused / playing |
| `fc` / `sat` | `0` \| `1` | Open the forecast card / satellite viewer (only one at a time; if both are `1`, forecast wins) |
| `warn` | `0` \| `1` | Show / hide the IMS weather warnings in the forecast card (default `1`). With `0` the warnings are not even requested |
| `timeline` | `0` | Start with the timeline bar collapsed |
| `city` | `auto` \| IMS location id | Forecast place: `auto` = nearest (default), or a fixed IMS id (e.g. `1` Jerusalem, `3` Haifa, `31` Eilat) |

---

## Embedding in a dashboard

```html
<iframe
  src="http://localhost:8002/index.html?embed=1&theme=dark&lat=32.0&lng=34.9&zoom=8"
  width="100%" height="360" style="border:0;border-radius:12px"
  allow="geolocation" loading="lazy" title="Rain radar"></iframe>
```

- Layout adapts to the **iframe's** size (media queries see the iframe as the viewport):
  - `≤ 900px wide or ≤ 640px tall` → compact: icon-only tools, forecast/satellite become a
    centred bottom sheet above the timeline.
  - Forecast and satellite are never shown together (any screen size).
  - `≤ 600px wide` → full-width timeline.
  - `≤ 480px tall` (dashboard tiles) → no frame-dot strip (progress bar scrubs), trimmed forecast card.
  - Tested down to 320×568 and a 480×300 tile.
- The `--dock-h` CSS variable (timeline height, set by JS) keeps floating cards clear of the timeline.
- `allow="geolocation"` is needed for the 📍 button inside an iframe.
- Minimal viewer tile: `?embed=1&controls=0&tools=0`.

## Timeline & cards

- Timeline card: time (+ "Forecast" badge) → active layer tags on their own line → segmented
  strip (one segment per frame; tap/drag to seek, played frames green) → one centered row of
  every action: ◎ my location · ⟳ refresh radar · ◀ · ⏯ · ▶ · ⏭ jump to latest (disabled while playing).
  The side panel no longer has action buttons. With `?controls=0` everything is still reachable.
  On short tiles (≤480px tall) it collapses to one row: buttons + time/tags, centered together.
- Opening the forecast or satellite card collapses the side panel; closing the card restores it,
  unless the panel was moved by hand in between. The saved panel preference isn't changed.
- Forecast and satellite cards are mutually exclusive and share one slot: top-left, right of the
  map buttons on desktop; a bottom sheet above the timeline on compact screens. A tall card
  scrolls inside itself instead of growing into the buttons or the timeline.

## Keyboard

| Key | Action |
|-----|--------|
| Space | Play / pause |
| ← / → | Previous / next frame (pauses playback) |
| C | Show / hide side panel |
| Esc | Hide side panel |

Shortcuts are ignored while a control (slider, switch, select, button) has focus.

---

## IMS Bounds Calibration

The IMS radar is an image overlay stretched over geographic bounds.
To calibrate, add `?cal=1` to the URL, enable the IMS layer, and use the
sliders in the **IMS Bounds Calibration** panel to align the overlay with
RainViewer tiles (pause on a frame where both sources show rain in the same region).

Hit **📋 Copy** to get the bounds array, then paste it into `imsBounds` in the HTML.

### Current bounds (from ims.gov.il source — `set_satellite_radar_on_map`, `IMSRadar` case)
```js
let imsBounds = [[29.4468656950938161, 31.7662931774178858], [34.5318966003582659, 37.8648132475530090]];
```

---

## RainViewer Tile Limits

RainViewer tiles only support up to **zoom level 7**. Requesting zoom 8+ returns
a "Zoom Level Not Supported" PNG (HTTP 200, not an error). Fix: `maxNativeZoom: 7`.

```js
{ tileSize: 256, opacity: 0, zIndex: 200, maxNativeZoom: 7, maxZoom: 19 }
```

---

## Data Sources

| Source | Update interval | Coverage | Layer type |
|--------|----------------|----------|------------|
| RainViewer | ~10 min | Global | `L.tileLayer` |
| IMS (שה"מ) | ~5 min | Israel region | `L.imageOverlay` |

Both sources are shown simultaneously at every animation frame using nearest-available
timestamp (not requiring exact timestamp matches).

---

## Cross-source alignment (measured 2026-12-06)

Method: same-moment frames from IMSRadar, the IMS composite and RainViewer (z7 tiles)
were resampled to one 0.005° lat/lng grid. For each pair, the shift that best overlaps
the rain areas was measured (5 frame pairs, rain moving east ~6 km / 10 min).

- **Projection:** treating the IMS images as Web Mercator fits better than linear-in-latitude
  (overlap 0.25 vs 0.21). `L.imageOverlay`'s linear stretch is therefore correct; no warping needed.
- **IMSRadar bounds:** identical to IMS's own `RADAR_IMAGE_BOUNDS.IMSRadar`. Kept as the reference.
- **Composite bounds:** IMS's published box puts the composite ~2.8 km south of IMSRadar
  (+0.020…+0.030°, median +0.025°; no east-west error) → `IMS_COMPOSITE_LAT_FIX = 0.025`.
- **Time labels differ:** composite labelled T ≈ IMSRadar T+5 min; RainViewer labelled T ≈
  IMSRadar T−10 min. Most of the visible "shift" was this lag (6–8 km east-west), not coordinates.
  `CLOCK_OFFSET_S` pairs frames on the IMSRadar clock.
- **Remaining:** IMSRadar ≈ 2 km south of RainViewer. Which one is right is unknown (no ground
  reference in the images), so this is left uncorrected.

---

## Rain start/stop & walk windows (forecast card)

- **Next ~60 min: radar nowcast** done in the browser from the IMSRadar PNGs
  (`fetchRadarRain` / `ncForecast` in `js/nowcast.js`). `nowcast.js` has no DOM code and is the one copy the page,
  the HA runner and `tools/nowcast-eval.js` all run: the page passes it a canvas-based image loader,
  Node (`tools/nowcast-core.js`) a PNG decoder. Edge cases are pinned in `tests/nowcast.test.js`. Method:
  1. Latest frame and one 10–25 min older, 2×2 max-pooled to a 470×470 grid (~1.3 km cells);
     colour → rough rate (teal/blue ~1, green ~4, yellow ~12, red ~30 mm/h).
     IMS sometimes publishes the same image twice, so identical frames are skipped.
  2. Motion = the shift that best overlaps old echo onto new (overlap ÷ union), coarse ±24 cells, then refined.
     Then per area: 24-cell (~30 km) blocks with enough echo get their own shift, searched within ±6 cells
     of the overall one; blocks without echo keep the overall motion; one pass of neighbour smoothing.
  3. Rain at the spot in L min = echo now at the point found by tracing the motion field back from the
     spot for L min (1-min steps, bilinear between block centres), in a neighbourhood that widens with lead
     (2→5 cells). Wet if ≥ 30 % of it has echo. Output is 5-min slots.
- **After that: Open-Meteo** `minutely_15=precipitation` (15-min slots, keyless). For Israel these are
  smoothed from hourly models, and the models disagree a lot.
- Back-test 2026-12-06 (21 runs, 1 day): JS motion matched the Python prototype (ENE ~57 km/h, 18 ms).
  Spot accuracy where any method said rain: 76 % / 71 % / 66 % / 61 % at ≤15 / 30 / 45 / 60 min vs.
  63 / 49 / 45 / 40 % for "rain stays put". Only one weather situation so far; re-check on other days.
- Re-check 2026-12-07 (~26 h, 308 forecast times, 592 spots): one motion for the whole image → 69 / 61 / 54 / 49 %
  vs. 54 / 44 / 45 / 44 % for "rain stays put"; per-area motion → 70 / 63 / 56 / 51 %. Block size 24–60,
  radius 6–10 and smoothing 0–2 all within ~1 point of each other. Tel Aviv coast is still poor beyond
  30 min (~20 %, 85 % false alarms): cells that die before landfall, not wrong motion (speed ×0.5…1.25
  and a lead-dependent wet threshold were tried and didn't help).
- Limits: no growth/decay, no new cells forming; weak edges of
  radar range (far south, e.g. Eilat) may show dry when it isn't.
- "Stopped" needs ≥ 30 min dry; walk windows = first dry run ≥ 15 min and ≥ 60 min.
- Refreshes every 5 min while the card is open (new IMS frame every 5 min).

### Scoring & tuning the nowcast

`server.py` saves every IMSRadar frame to `radar-archive/YYYY-MM-DD/` in the folder you run it from (add-on: `/data/radar-archive`),
checking every 5 min and keeping 30 days (`ARCHIVE_DAYS`, `0` = off). Dry frames are ~0.5 KB, rainy ones ~40 KB.

```bash
node tools/nowcast-eval.js                         # all archived days, ~600 spots across Israel
node tools/nowcast-eval.js --at 32.08,34.78        # one spot + how early/late rain start/stop was called
node tools/nowcast-eval.js --days 7                # last 7 days only
node tools/nowcast-eval.js --set NC_WET_FRAC=0.2   # try another value (names: TUNABLES in nowcast.js)
node tools/nowcast-eval.js --dir ./ha-archive      # a copy of the add-on's /data/radar-archive
```
TODO: an easy way to pull the add-on's archive to the Mac (its `/data` isn't visible from the SSH add-on
by default). Until then the Mac's own dev server collects whenever it runs.
It runs `js/nowcast.js`, the same file the page and the add-on run, so it always scores the shipped code.
"Truth" is the radar itself at the later time, not a rain gauge. Compare against the
"rain-stays-put" column: a change only helps if the nowcast column goes up there too.

---

## Forecast location

- Default is **📍 Nearest**: the closest IMS town to the **device location** (browser geolocation,
  asked only when the forecast card is open), or — if that's denied/unavailable — to the **map
  centre** (which follows the URL `lat`/`lng`, and updates as you pan). The card footer says which.
- The 📍 locate button also feeds the device location to the forecast.
- Picking a place by hand pins it (saved); choose "📍 …" at the top of the list to go back to auto.
- Places come live from `https://ims.gov.il/en/locations_info` (175 incl. parks, with coordinates);
  the 102 towns are built into `js/forecast.js` as a fallback. Parks are selectable but never auto-picked.
- ⚠️ The old hard-coded list had wrong ids (e.g. "Eilat" → 36 = Elad, "Tiberias" → 34 = Nes Ziona).
  Saved choices from it are not migrated: everyone starts on auto.
- **⟳ Refresh** (card header, next to ✕) recalculates the rain odds now: in auto mode it re-reads
  the device location (only if permission was already granted, never a new prompt) and re-picks the
  nearest town, then re-fetches the IMS forecast, IMS radar nowcast and Open-Meteo with
  `cache: 'no-cache'`. A pinned place stays pinned. It spins and is disabled while running, and the card dims (`aria-busy`).

---

## Home Assistant add-on (sidebar panel over HA's HTTPS)

`ha-addon/israeli_weather/` is an add-on with **Ingress**, installed from this GitHub repository. HA proxies it under its own
HTTPS and login at `/api/hassio_ingress/<token>/` and adds a **Rain radar** sidebar entry.
No separate certificate or open port is needed.

- That's why all app URLs are **relative** (`proxy-ims/...`, not `/proxy-ims/...`). Keep them that way.
- `server.py` serves the app at `/`, reads `PORT`, and doesn't open a browser when `HEADLESS=1`.

Release (everyone, including the maintainer, updates through HA's add-on store):
1. `node --test tests/` (optional: `ha-addon/deploy.sh <user>@<ha-host>` to try it on HA first).
2. Bump `version` in `ha-addon/israeli_weather/config.yaml` and add a `CHANGELOG.md` entry.
   HA only offers an update when the version goes up.
3. Commit and push to `main`.
4. In HA: Add-on Store → ⋮ → Check for updates → the add-on shows the update → Update
   (HA builds it on the box from the Dockerfile).

First install: add `https://github.com/Amir-Yu/israeliWeather2day` under Add-on Store → ⋮ → Repositories
(or the button in README.md) → Israeli Weather Radar → Install → Start → enable "Show in sidebar".

### Controlling the app from HA (add-on 1.1.0+)

**1. Add-on options** (Settings → Add-ons → Israeli Weather Radar → Configuration): theme, map,
lat/lng/zoom, layers (rainviewer/ims/composite), play, city, `extra_params` (raw, e.g. `tools=0&timeline=0`).
They apply to every page opened at `/` (sidebar panel and port 8443).
Precedence: **URL params > add-on options > settings saved in the page**. Blank options don't override.
The server does this with a relative redirect (`./?…`), so it stays inside the Ingress prefix.

**2. Rain Radar Map card (recommended for dashboards, add-on 1.6.0+).** `custom:rain-radar-map-card` from the
rain-radar-card repo opens an ingress session itself (`supervisor/ingress/info` + `/session` websocket commands,
revalidated every minute) and sets the `ingress_session` cookie, then iframes the ingress URL. Non-admins may call
those commands because `panel_admin: false`. The card finds the add-on via the `addon` attribute (the slug) that the
runner puts on `sensor.rain_radar_summary`. Small tiles (≤480px tall and ≤420px wide) hide the locate/refresh buttons and layer tag.

**3. Webpage (iframe) cards with their own params** need the HTTPS port (`https: true`; it serves the
HA certificate from `/ssl` and reloads it daily). Ingress URLs aren't reliable in cards: they
need a short-lived ingress session cookie. Port 8443 has **no HA login**, so don't forward it on the router.
```yaml
type: iframe            # "Webpage" card
url: https://<your-ha-domain>:8443/?embed=1&controls=0&tools=0&theme=dark&city=3
aspect_ratio: 60%
```
Use the domain the certificate is issued for. Inside the LAN it must resolve to the HA box (e.g. a DNS rewrite).
