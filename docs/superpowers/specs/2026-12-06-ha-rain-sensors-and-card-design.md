# Rain nowcast in Home Assistant: sensors + forecast card — design

Date: 2026-12-06 · Status: draft, awaiting approval

## Intent

The add-on already shows the rain radar in HA's sidebar, and the page already predicts rain at a spot
for the next hour (radar nowcast) and the next ~12 h (Open-Meteo model). That prediction only runs
while someone has the page open. This work makes it run **inside the add-on, on its own, every few
minutes**, publishes it as **HA entities**, and adds a **native dashboard card** that shows it.

Two audiences:
1. **People planning** ("rain in ~40 min, easing around 15:30"): a dashboard card, and phone
   notifications via a ready-made blueprint.
2. **Automations** that act shortly before rain. What they do (close windows, awning, irrigation…)
   is each user's choice, so the add-on reports facts and certainty and never decides the action.

It will be shared with the Israeli HA community (public GitHub add-on repository).

## Goals

- Prediction for **HA's Home location**, refreshed every 5 min, with no browser open.
- Entities that work in automations without template logic, grouped under one device.
- A native Lovelace card: rain headline, next-hours bars, dry windows, current conditions.
- **One copy of the prediction logic**: HA and the map must never disagree.
- Installable by community users without editing files (location from HA, MQTT login automatic).

## Non-goals (for now)

- Choosing or performing physical actions.
- Multiple locations (work, school). Home only; keep the code shaped so a list could come later.
- Live control of an open map from HA automations.
- Replacing a local rain sensor. Docs recommend one as the trigger for 1–5-minute actions.

## Anti-goals (failure even if it "works")

- HA predicting something different from what the map/panel shows for the same place.
- Secrets reaching browsers or the repo.
- An add-on too heavy for Raspberry Pi-class HA boxes.
- Flooding IMS with requests from many installs.

## Constraints

- **The prediction logic belongs to the other session** (the nowcast in `app.js`, still being tuned,
  with `tools/nowcast-eval.js` for scoring). This work consumes it **unchanged**. Changes to its
  structure (markers, function names) are coordinated with that session.
- IMS radar: one frame per 5 min, published ~5–10 min after it was taken. Starting rain can't be
  timed to within a couple of minutes. Docs must say so.
- Arch: amd64, aarch64, armv7. Alpine `nodejs` exists for all three.
- Server allowlist (`STATIC_FILES` in `server.py`): any new file the page loads must be added.
- MQTT discovery has **no `weather` platform**: forecast data goes into sensor attributes.

## Approaches

**Where the prediction runs** (decided: A)
- **A. Same JavaScript, run by Node inside the add-on.** Chosen. `tools/nowcast-eval.js` already does
  this with no dependencies: it pulls the nowcast functions out of `app.js` and decodes PNGs with
  Node's zlib. Cost: ~50 MB for Node in the image.
- B. Port to Python: rejected. Two copies would drift while the logic is still being tuned.
- Headless browser: rejected. Far too heavy.

**How entities reach HA** (decided)
- **MQTT discovery** when a broker is available (Supervisor provides the login: `services: [mqtt:want]`).
  These are real entities with unique IDs, one device, renamable, assignable to areas.
- **Fallback: Core REST API** (`homeassistant_api: true`, `POST /core/api/states/...`) when there's
  no broker. Entities can't be edited in the UI and show unavailable until the next run after an HA restart.
- Separate HACS integration: rejected. A second component for every user.

**Forecast card** (decided: A)
- **A. Native Lovelace card** reading the entities. Chosen. It looks like HA, works remotely, and
  needs no iframe or port 8443.
- B. "Forecast-only" page in a Webpage card: rejected. It needs port 8443 (LAN-only, no login), so it fails for remote and most community users.

## Design

### 1. Shared nowcast loader
Move the "pull the nowcast out of `app.js`" code and the zlib PNG decoder from
`tools/nowcast-eval.js` into one module (e.g. `tools/nowcast-core.js`). The eval tool and the
add-on runner both use it, so there's still exactly one extraction point. Also extract
`fetchModelRain`, `describeRain`, `findWalkWindows` and their helpers (`when`, `slotEnd`,
`dryRunStart`, `fmtDur`, `hhmm`) so the headline and detail text are identical to the panel's.
*(Coordinate with the nowcast session: this touches its tool.)*

### 2. Runner (Node, in the add-on)
- Every 5 min, aligned to IMS publication (about :01 past each 5-min mark):
  1. Get Home lat/lon from HA (`/core/api/config`). Option override: `home_lat`/`home_lon`.
  2. Radar slots via the shared nowcast (IMS frames fetched directly, at most one list + two PNGs per run; reuse cached frames).
  3. Model slots via Open-Meteo (once per 15 min is enough).
  4. IMS city forecast for the nearest IMS town (current + hourly), once per 30 min.
  5. Compute entity states (below) and hand them to the publisher.
- Failure of any source degrades gracefully (e.g. radar stale → model only, `source` attribute says so).
- Process model: builder's call (separate long-running Node process started next to `server.py`
  by a run script, or `server.py` spawning it). It must restart on crash and log one line per run.

### 3. Entities (one device: "Rain radar")
| Entity | Type | State | Notes |
|---|---|---|---|
| `binary_sensor.rain_radar_raining` | binary | on/off | first slot wet |
| `binary_sensor.rain_radar_rain_soon` | binary | on/off | rain starts within **lead** min with confidence ≥ **threshold** (add-on options; defaults 15 min / 50 %) |
| `sensor.rain_radar_starts_in` | min | number / unknown | unknown if no rain within horizon |
| `sensor.rain_radar_stops_in` | min | number / unknown | while raining |
| `sensor.rain_radar_intensity` | enum | none/light/moderate/heavy | from slot rate |
| `sensor.rain_radar_confidence` | % | 0–100 | share of neighbourhood with echo at the predicted start (radar slots); model slots → fixed lower value, documented |
| `sensor.rain_radar_summary` | text | headline (≤ 255 chars) | attributes below |

`summary` attributes: `detail`, `walk_windows`, `slots` (time, dur, mm, wet, src: radar|model; next
6 h only, to keep attributes small), `source` (radar+model / model only), `radar_age_min`,
`motion_kmh`, `updated`, plus `ims` = { place, current {temp, humidity, wind, gust, uv, icon code},
hourly [next 6 h] } for the card.

### 4. Publisher
MQTT discovery with retained config and state, availability topic (offline on stop), all under one
`device`. Fallback REST states if no MQTT service. Library choice: builder's call (Node needs a
minimal MQTT client; vendored or `mqtt` npm package. Prefer no runtime npm install at container start).

### 5. Card (`rain-radar-card`)
- Vanilla web component, no build step, uses HA theme CSS variables, light/dark automatic.
- Config: `entity` (the summary sensor; required), `show_current`, `show_hourly`, `show_bars`, `title`.
- Layout mirrors the existing forecast panel: headline + detail, 6-h rain bars (radar slots
  distinguished from model slots), dry windows, current conditions, hourly strip.
- Distribution (superseded in 1.5.1: the card now ships as its own HACS repo, Amir-Yu/rain-radar-card): **(my call)** the add-on copies the card to `/config/www/rain-radar/` at start
  (`map: homeassistant_config:rw`… or `addon_config`), and the README tells users to add the
  `/local/rain-radar/rain-radar-card.js` resource. HACS packaging later.

### 6. Blueprint
`blueprints/automation/rain_heads_up.yaml`: notify chosen device(s) when `rain_soon` turns on, and
optionally when rain stops. Message uses `summary` + `detail`.

### 7. Options added to the add-on
`sensors` (on/off; default on), `home_lat`, `home_lon` (blank = HA Home), `soon_lead_min` (15),
`soon_confidence` (50), `language` (en/he; entity names + card text; **default en (my call)**).

### 8. Public release prep (same project, last)
README (install, entities, card, blueprint, timing limits), LICENSE, `repository.yaml`, IMS and
Open-Meteo attribution, IMS request budget per install documented.

## Left to the builder
Process model of the runner; MQTT client choice; exact rate-to-intensity thresholds (reuse
`ncRate`'s bands); card markup; how the card is copied (which `map` type); test approach (the
eval tool's archived frames make a good offline fixture for the runner).

## Calls I made (check these)
- Card is copied by the add-on to `/config/www`, not shipped via HACS first.
- `rain_soon` defaults: 15 min lead, 50 % confidence.
- Entity names in English by default, Hebrew optional.
- Slots in attributes limited to the next 6 h.
- Home location from HA, with an optional override.
