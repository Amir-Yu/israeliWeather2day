# HA Rain Sensors + Forecast Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the app's rain nowcast inside the HA add-on every 5 min, publish it as HA entities (MQTT discovery, REST fallback), and show it in a native Lovelace card.

**Architecture:** A dependency-free Node runner in the add-on loads the nowcast functions straight out of `app.js` (same extraction the eval tool uses, moved into a shared core), computes entity states, and publishes them. A vanilla web-component card reads the summary sensor's attributes. The existing Python `server.py` is untouched except where noted.

**Tech Stack:** Node ≥ 18 (built-in `fetch`, `zlib`, `node:test`), no npm packages; Alpine `nodejs` + `tzdata`; MQTT 3.1.1; HA Supervisor API; Lovelace custom card (vanilla JS).

**Spec:** `docs/superpowers/specs/2026-12-06-ha-rain-sensors-and-card-design.md`

**No git yet:** this folder is not a repository and the user commits only on request. Every "Checkpoint" step = run the full test suite (`node --test tests/`) and stop if anything fails. No commits.

## Global Constraints

- One copy of the prediction logic: the runner **must** use the functions in `app.js` (via `tools/nowcast-core.js`), never re-implement them.
- The nowcast in `app.js` and `tools/nowcast-eval.js` belong to another session. Tasks 1–2 touch them: **message that session before starting, and keep its changes small**.
- No npm dependencies at runtime or for tests.
- Arch: amd64, aarch64, armv7.
- No secrets in logs, errors, attributes or the repo (OWM key, MQTT password, Supervisor token).
- Entity ids: `binary_sensor.rain_radar_raining`, `binary_sensor.rain_radar_rain_soon`, `sensor.rain_radar_starts_in`, `sensor.rain_radar_stops_in`, `sensor.rain_radar_intensity`, `sensor.rain_radar_confidence`, `sensor.rain_radar_summary`.
- `rain_soon` defaults: lead **15** min, confidence **50** %. Slots in attributes: next **6 h** only. Summary state ≤ **255** chars.
- Model-sourced slots get confidence **30** (fixed, documented).
- Language option `en` (default) / `he`: entity names and the card's fixed labels. The headline/detail text comes from `describeRain` and stays English (documented limitation).

## Review Focus

1. **Container timezone.** Without `TZ`/`tzdata`, "until ~15:30" prints UTC (2–3 h off). Expect Israel local time. → Task 8 test.
2. **Radar stale, missing, or IMS down.** Entities must still update from the model: `source: "model only"`, confidence for radar-only fields `unknown`, no crash. → Task 7 test.
3. **Home outside radar coverage** (`ncForecast` returns null). Same as 2. → Task 7 test.
4. **HA or broker restart.** Entities come back without restarting the add-on (retained discovery + state, reconnect with backoff). → Task 5 test.
5. **No rain at all / raining now.** `starts_in` = `unknown` (not 0) when no wet slot in the horizon; `0` when raining now; `stops_in` `unknown` when dry. → Task 3 tests.

---

### Task 1: Shared nowcast core

**Files:**
- Create: `tools/nowcast-core.js`
- Modify: `tools/nowcast-eval.js` (use the core; delete its own extraction + PNG decoder)
- Create: `tests/nowcast-core.test.js`, `tests/fixtures/radar/` (copy 2 consecutive rainy PNGs from `radar-archive/`, ≥10 min apart, plus a trimmed `radar_satellite.json` listing them)

**Interfaces:**
- Produces:
  - `decodePNG(buf: Buffer) -> { w, h, data: Uint8Array /*RGBA*/ }` (moved as-is from the eval tool)
  - `loadNowcast({ appJs?: string /*path*/, imsBase: string, loadGrid?: (url) => Promise<Float32Array>, sets?: string[] }) -> NC`
  - `NC` = `{ fetchRainSlots(lat, lon, fetchOpts?) -> Promise<{slots, radarOk} | null>, describeRain(slots) -> {headline, detail}, findWalkWindows(slots) -> [{label, text}], dryRunStart(slots, from, minMin) -> index, RAIN_MIN_DRY_MIN, ncForecast, ncMotion, ncGridFromRGBA, parseIMSDateTime, NC_WET_FRAC, NC_NO_MOTION, RAIN_BAR_MINUTES }`
  - `gridLoaderFromHttp(fetchFn = fetch) -> (url) => Promise<Float32Array>`, with an LRU of 12 like `ncLoadGrid`.
- Extraction blocks (by marker, as the eval tool does today): `const imsRadarBounds`…`\n`; `function parseIMSDateTime`…`const AUTO_REFRESH_INTERVAL`; `const OPEN_METEO_API`…`function renderRainNowcast`; `const hhmm = d =>` (the one right after `renderRainNowcast`)…`let forecastRequest`.
  Prefix `const IMS_RADAR_API = imsBase + '/en/radar_satellite/1';` and suffix `ncLoadGrid = loadGrid;`. Radar image URLs in `fetchRadarRain` are `'proxy-ims' + file_name`: the loader maps a leading `proxy-ims` to `imsBase`.

- [ ] **Step 1:** Before changing anything, record the baseline: `node tools/nowcast-eval.js > /tmp/eval-before.txt` (needs `radar-archive/`).
- [ ] **Step 2: Write failing tests** in `tests/nowcast-core.test.js`:
  - `decodePNG` on a fixture PNG → `w === 940 && h === 940`, `data.length === 940*940*4`.
  - `loadNowcast({imsBase:'https://ims.gov.il'})` returns all `NC` members as functions/numbers.
  - `fetchRainSlots(32.08, 34.78)` with a stub `fetch` serving the fixture JSON and PNGs, and `Date.now` pinned to the newest fixture frame + 3 min → result non-null, `radarOk === true`, first slot `src === 'radar'`, slot `dur === 5`.
  - a marker missing from a fake `app.js` string → throws `app.js changed: can't find`.
- [ ] **Step 3:** Run `node --test tests/nowcast-core.test.js`. Expected: FAIL (module missing).
- [ ] **Step 4:** Implement `tools/nowcast-core.js`. Switch `tools/nowcast-eval.js` to `require('./nowcast-core')`.
- [ ] **Step 5:** Run the tests → PASS. Run `node tools/nowcast-eval.js > /tmp/eval-after.txt && diff /tmp/eval-before.txt /tmp/eval-after.txt` → no differences.
- [ ] **Step 6: Checkpoint.**

### Task 2: Confidence per radar slot

**Files:**
- Modify: `app.js` `ncForecast` (one property added to each pushed slot; coordinate with the nowcast session)
- Test: `tests/nowcast-core.test.js`

**Interfaces:**
- Produces: radar slots gain `frac: number` (0–1, share of the neighbourhood with echo). Model slots have no `frac`. Nothing else changes; `wet` is still `frac >= NC_WET_FRAC`.

- [ ] **Step 1: Failing test** `radar slots carry frac`: every radar slot from the fixture run has `typeof frac === 'number'`, `0 <= frac <= 1`, and `s.wet === (s.frac >= NC.NC_WET_FRAC)`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Add `frac` to the object pushed in `ncForecast`.
- [ ] **Step 4:** Run → PASS. Re-run the eval diff from Task 1 Step 5 → identical.
- [ ] **Step 5:** Load the page in WebKit (forecast card open): no page errors. **Checkpoint.**

### Task 3: Entity states (pure)

**Files:**
- Create: `runner/entities.js`, `tests/entities.test.js`

**Interfaces:**
- Consumes: `NC.describeRain`, `NC.findWalkWindows` (Task 1); slots with `frac` (Task 2).
- Produces:
  - `intensityOf(rateMmH: number) -> 'none'|'light'|'moderate'|'heavy'`: `0`→none, `<2.5` light, `<10` moderate, else heavy. (`rate = mm*60/dur`; `ncRate`'s 1/4/12/30 map to light/moderate/heavy/heavy.)
  - `computeStates(NC, res /*{slots, radarOk} | null*/, ims /*Task 4 snapshot | null*/, nowMs, { soonLeadMin = 15, soonConfidence = 50 } = {}) -> { raining: bool, rain_soon: bool, starts_in: number|null, stops_in: number|null, intensity, confidence: number|null, summary: string, attributes: object } | null`
  - `MODEL_CONFIDENCE = 30`
  - `entityDefs(lang: 'en'|'he') -> [{ component: 'binary_sensor'|'sensor', key, name, unit?, device_class?, state_class?, options?, icon }]` for the 7 entities (`key` = `raining`, `rain_soon`, `starts_in`, `stops_in`, `intensity`, `confidence`, `summary`). Hebrew names supplied for every entity.
- Rules: `starts_in` = minutes from `nowMs` to the first wet slot's `time`, rounded, `0` if slot 0 is wet, `null` if none. `stops_in` = minutes to `slots[NC.dryRunStart(slots, 0, NC.RAIN_MIN_DRY_MIN)].time` (same rule as the panel's "Rain stops ~"), `null` if dry now or if no dry run in the horizon. `confidence` = `round(frac*100)` of the start slot (or slot 0 when raining), `MODEL_CONFIDENCE` if that slot is a model slot, `null` if no rain. `rain_soon` = `starts_in !== null && starts_in <= soonLeadMin && confidence >= soonConfidence`. `summary` = headline truncated to 255. `attributes` = `{ detail, walk_windows, slots: next 6 h as {time: ISO, dur, mm, wet, src, frac?}, source: 'radar+model'|'model only', updated: ISO, ims }`. `res === null` → returns `null`.

- [ ] **Step 1: Failing tests** (pin `Date.now` to `nowMs`):
  - all-dry 12 h → `raining false, starts_in null, stops_in null, confidence null, rain_soon false, intensity 'none'`.
  - radar slot 2 wet (`frac 0.6`, slot 2 at +10 min) → `starts_in 10, confidence 60, rain_soon true`.
  - same with `frac 0.4` → `rain_soon false`.
  - first wet slot is a model slot at +90 min → `starts_in 90, confidence 30, rain_soon false`.
  - raining now, dry from +45 min for ≥30 min → `raining true, starts_in 0, stops_in 45`.
  - headline 300 chars → `summary.length === 255`.
  - attributes.slots excludes slots ≥ 6 h ahead; `source` is `'model only'` when `radarOk` false.
  - `intensityOf(0,1,4,12)` → none, light, moderate, heavy.
  - `entityDefs('he')` names are all non-ASCII; `entityDefs('en')` keys are exactly the 7 above.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5: Checkpoint.**

### Task 4: IMS place + current conditions

**Files:**
- Create: `runner/ims.js`, `tests/ims.test.js`, `tests/fixtures/ims/locations_info.json`, `tests/fixtures/ims/forecast_data_1.json` (capture once with `curl https://ims.gov.il/en/locations_info` and `/en/forecast_data/1`).

**Interfaces:**
- Produces:
  - `nearestTown(locations, lat, lon) -> { id, name }` (great-circle distance; skip parks the same way `app.js` does when it auto-picks).
  - `imsSnapshot(forecastData, nowMs) -> { place, current: { temp, humidity, wind, gust, uv, code }, hourly: [{ time: ISO, temp, code }] /*next 6 h*/ } | null` (mirror `renderForecast`'s day/nearest-hour choice).
  - `fetchIms(lat, lon, { fetchFn, imsBase, nowMs }) -> Promise<snapshot | null>`, with locations cached 24 h and forecast cached 30 min in memory.

- [ ] **Step 1: Failing tests:** nearest to (31.7780, 35.2000) is id 1. A snapshot from the fixture has a numeric `current.temp` and `hourly.length <= 6`. `fetchIms` with a throwing `fetchFn` → `null`. A second call inside 30 min makes no new forecast request.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Checkpoint.**

### Task 5: Minimal MQTT client

**Files:**
- Create: `runner/mqtt.js`, `tests/mqtt.test.js`

**Interfaces:**
- Produces: `connectMqtt({ host, port, username, password, clientId, will: { topic, payload, retain }, keepalive = 60 }) -> client` with `client.publish(topic, payload: string, { retain }) -> void` (QoS 0, queued while disconnected), `client.on('connect'|'close', fn)`, `client.end()`. MQTT 3.1.1 over TCP; reconnect with backoff 1 s → 60 s; PINGREQ at keepalive; re-sends nothing on reconnect except via the `connect` event (the publisher re-publishes).

- [ ] **Step 1: Failing tests** against a throwaway broker: `docker run -d --rm --name mq-test -p 18830:1883 eclipse-mosquitto:2 mosquitto -c /mosquitto-no-auth.conf`. Publish retained `t/a` = `x` → a second client (`docker exec mq-test mosquitto_sub -t t/a -C 1 -W 5`) prints `x`. **Restart test** (Review Focus 4): `docker restart mq-test` → `connect` fires again within 10 s, and a publish after that is received. End the client → the broker log shows a clean disconnect, and the will is *not* published. Kill the socket → the will is published.
- [ ] **Step 2–4:** FAIL → implement → PASS. Stop the container. **Step 5: Checkpoint.**

### Task 6: Publisher (MQTT discovery + REST fallback)

**Files:**
- Create: `runner/publish.js`, `tests/publish.test.js`

**Interfaces:**
- Consumes: `entityDefs` (Task 3), `connectMqtt` (Task 5).
- Produces: `createPublisher({ mode: 'mqtt'|'rest', mqtt?: client, rest?: { base, token, fetchFn }, lang, version }) -> { publish(states) -> Promise<void>, close() }`
- MQTT layout: discovery `homeassistant/<component>/rain_radar/<key>/config` (retained) with `unique_id: rain_radar_<key>`, `default_entity_id`/`object_id` so the ids match Global Constraints, `has_entity_name: true`, `device: { identifiers: ['rain_radar'], name: 'Rain radar', manufacturer: 'israeliWeather2day', model: 'IMS nowcast add-on', sw_version: version }`, `availability_topic: rain_radar/status`. State `rain_radar/<key>/state` (retained; binary `ON`/`OFF`; `null` → `None`). Attributes `rain_radar/summary/attributes` (JSON, retained). Discovery is (re)published on every `connect`.
- REST: `POST {base}/core/api/states/<entity_id>` with `{ state, attributes: { friendly_name, unit_of_measurement, device_class, icon, ...summary attrs } }`. `null` → `unknown`, booleans → `on`/`off`.
- Never log payloads containing tokens; errors log the status code only.

- [ ] **Step 1: Failing tests** with a fake MQTT client recording publishes: 7 discovery topics on connect, all retained, unique ids as above. States for a sample `computeStates` result. A reconnect re-publishes discovery. REST mode with a stub `fetchFn` makes 7 POSTs to the right URLs, with `starts_in: null` → `"unknown"`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Checkpoint.**

### Task 7: Runner main loop

**Files:**
- Create: `runner/main.js`, `tests/main.test.js`

**Interfaces:**
- Consumes: Tasks 1, 3, 4, 6.
- Produces: `runOnce({ NC, fetchFn, home: {lat, lon}, publisher, opts, nowMs }) -> Promise<{ ok: boolean, source }>`; `resolveHome({ options, supervisor }) -> {lat, lon}` (options `home_lat`/`home_lon` win, else `GET http://supervisor/core/api/config` → `latitude`/`longitude`); `main()` reads `/data/options.json`, picks MQTT (`GET http://supervisor/services/mqtt` ok) else REST, then runs `runOnce` immediately and every 5 min at minute ≡ 1 (mod 5), second 30. One log line per run: `rain: <source> starts_in=<n|-> conf=<n|->`. Exits 0 when `options.sensors === false`.
- Failure rules: exception in IMS city fetch → `ims: null`, still publish. `fetchRainSlots` null → no publish, log `no data`, keep the previous states (they're retained).

- [ ] **Step 1: Failing tests:** (a) radar list request throws → the model still produces slots → published `source === 'model only'` (Review Focus 2). (b) Home at (40.0, 20.0), outside radar → `model only`, no throw (Review Focus 3). (c) everything fails → `ok false`, publisher not called. (d) `resolveHome` prefers options over the supervisor.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Run against the real network locally: `HOME_LAT=32.08 HOME_LON=34.78 node runner/main.js --once --dry-run` prints the states JSON. **Checkpoint.**

### Task 8: Add-on packaging + deploy

**Files:**
- Modify: `ha-addon/israeli_weather/Dockerfile` (`apk add --no-cache nodejs tzdata`; copy `runner/`, `tools/nowcast-core.js`, `card/`), `ha-addon/israeli_weather/config.yaml` (version `1.4.0`; `homeassistant_api: true`; `services: [mqtt:want]`; `map` add `{type: homeassistant_config, read_only: false}`; options/schema `sensors: bool` (true), `home_lat: float?`, `home_lon: float?`, `soon_lead_min: int(1,120)` (15), `soon_confidence: int(0,100)` (50), `language: list(en|he)` (en)), `translations/en.yaml`, `ha-addon/sync.sh` (copy the new folders), `server.py` only if a new file must be served (none expected).
- Create: `ha-addon/israeli_weather/run.sh`: copy `card/rain-radar-card.js` to `/homeassistant/www/rain-radar/` (mkdir -p); start `while true; do node /app/runner/main.js; sleep 10; done &`; `exec python3 /app/server.py`.

- [ ] **Step 1:** Build locally: `docker build -t iw-test ha-addon/israeli_weather` → succeeds. (Run `ha-addon/sync.sh` first.)
- [ ] **Step 2 (Review Focus 1):** `docker run --rm -e TZ=Asia/Jerusalem iw-test node -e "console.log(new Date(Date.UTC(2026,0,1,12)).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',hour12:false}))"` → prints `14:00`.
- [ ] **Step 3:** Check whether the user's HA has an MQTT broker (`GET /services/mqtt` via the SSH flow in NOTES.local.md). Report the result before deploying.
- [ ] **Step 4:** Deploy: `ha-addon/sync.sh <ssh target from NOTES.local.md>`. Add-on log shows a `rain:` line within 6 min. The 7 entities exist (`GET /core/api/states/sensor.rain_radar_summary` → 200) with the ids from Global Constraints.
- [ ] **Step 5:** Restart HA Core (only with the user's OK); entities return within 6 min (Review Focus 4). **Checkpoint.**

### Task 9: Lovelace card

**Files:**
- Create: `card/rain-radar-card.js`, `tests/card.test.js`, `tests/card-harness.html` (local visual check with a fake `hass`)

**Interfaces:**
- Consumes: `sensor.rain_radar_summary` state + attributes (Task 3 shape).
- Produces: custom element `rain-radar-card`, `window.customCards` entry; config `{ entity: string (required), title?, show_current = true, show_hourly = true, show_bars = true }`; `setConfig` throws `Entity required` without `entity`; `getCardSize() -> 4`. Exports pure `cardModel(stateObj, nowMs, lang) -> { headline, detail, bars: [{ left%, width%, level 0-3, src }], walks, current, hourly }` (file guards `customElements`/`HTMLElement` so Node can import it).
- Look: HA theme variables only (`--primary-text-color`, `--secondary-text-color`, `--card-background-color`, `--divider-color`), radar bars and model bars told apart (solid vs hatched), Hebrew labels when `hass.locale.language === 'he'` (RTL), attribution line "IMS · Open-Meteo".

- [ ] **Step 1: Failing tests:** `cardModel` with fixture attributes → headline equals the state, `bars.length` equals `slots.length`, and model slots have `src 'model'`. State `unavailable` → model has `headline: 'Unavailable'` and no bars. `setConfig({})` throws.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Visual: serve the repo root, open `tests/card-harness.html` in Playwright WebKit in light and dark, at 300 px and 500 px wide. Screenshots show no overflow (compare `scrollWidth <= clientWidth` in the card root).
- [ ] **Step 6:** Rebuild + deploy (Task 8 Step 4). The file exists at `/homeassistant/www/rain-radar/rain-radar-card.js`. **Checkpoint**, then ask the user to add the resource `/local/rain-radar/rain-radar-card.js` and a card `type: custom:rain-radar-card, entity: sensor.rain_radar_summary`.

### Task 10: Notification blueprint

**Files:**
- Create: `blueprints/automation/rain_heads_up.yaml`

**Interfaces:**
- Inputs: `rain_soon_entity` (default `binary_sensor.rain_radar_rain_soon`), `summary_entity` (default `sensor.rain_radar_summary`), `notify_device` (mobile_app device selector), `notify_on_stop` (bool, default false), `raining_entity` (default `binary_sensor.rain_radar_raining`). Trigger: `rain_soon` off→on; optional `raining` on→off. Message: `{{ states(summary) }} — {{ state_attr(summary,'detail') }}`. Mode `single`, max one notification per 30 min (condition on `last_triggered`).

- [ ] **Step 1:** Parse check: `ruby -ryaml -e 'Psych.unsafe_load_file("blueprints/automation/rain_heads_up.yaml")'` → no error.
- [ ] **Step 2:** With the user's OK, import on their HA and create one automation from it; trigger it via Developer Tools by setting `binary_sensor.rain_radar_rain_soon` to `on` → the phone gets the message. **Checkpoint.**

### Task 11: Public release prep

**Files:**
- Create: `README.md` (what it is; install via the repository URL; options; entities table; card; blueprint; the timing limit (radar 5–10 min old, use a local rain sensor for 1–5-min actions); IMS request budget per install (≈ 1 list + 1 new PNG / 5 min, forecast / 30 min); credits: IMS, RainViewer, Open-Meteo, OpenWeatherMap, Leaflet), `LICENSE` (**MIT, unless the user picks another**), `repository.yaml` (`name`, `url`, `maintainer` = GitHub handle only, no email), `ha-addon/israeli_weather/DOCS.md` (shown in the add-on's Documentation tab).
- Modify: `ha-addon/israeli_weather/config.yaml` `url` → the final repo URL (ask the user for it).

- [ ] **Step 1:** Run the privacy scan from the session (names, emails, IPs, domains, `/Users/`, 32-hex keys) over all non-ignored files → only generic mentions.
- [ ] **Step 2:** `node --test tests/` → all pass. **Checkpoint**, then hand over for the user to `git init` / push when they choose.
