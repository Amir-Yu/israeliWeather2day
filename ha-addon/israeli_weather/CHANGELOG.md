# Changelog

## 1.7.1

- The map credit, README and add-on docs now say, as the Israel Meteorological Service (IMS) terms of use require, that IMS is not liable for the information and is not a party to its publication.
- Fix: when the map credit wraps on a small screen or tile, the timeline now sits above it instead of covering it.

## 1.7.0

- Fix: the forecast card could stay on its empty placeholders (`--°`) when one of its requests hung (Open-Meteo, IMS). Every request now has a timeout, each part of the card is drawn as soon as it arrives, and a failed forecast says so in the footer.
- The rain text and the rain heads-up notification use a plain hyphen instead of a long dash ("Dry - no rain in the next 12 h").
- New entities from the Israel Meteorological Service: `sensor.rain_radar_warning_level` (none, yellow, orange, red) and `sensor.rain_radar_warning_summary` for the official warnings in force at your nearest IMS town, with IMS's own wording and times in the attributes; `sensor.rain_radar_rain_next_6h` (mm) and `sensor.rain_radar_rain_chance_6h` (%) from the IMS hourly forecast, with 24 hours of detail in the attributes.
- The forecast panel shows the official IMS warnings for the chosen town as a coloured banner (yellow, orange, red; tap one to read IMS's text), and the rain chance under each hour. The page and the sensors use the same matching code (`js/warnings.js`).
- New blueprint **Weather warning heads-up** (`blueprints/automation/weather_warning.yaml`): a phone notification when IMS issues or raises a warning at or above a chosen level, with the same hour range and silent-mode options as the rain blueprint.
- Settings has a new **Weather warnings (IMS)** switch (URL: `warn=0` or `warn=1`) that shows or hides the warning banner in the forecast card. The warning sensors are unaffected.
- The map's attribution line now credits the Israel Meteorological Service (link to ims.gov.il) for the radar, forecasts and warnings.
- Warnings are checked every 10 minutes. If IMS can't be reached the last answer is kept for up to 3 hours and flagged `stale`.
- Exclude `sensor.rain_radar_rain_next_6h` from the recorder together with the summary (see the README).

## 1.6.6

- Security hardening. The web server drops idle connections after 10 seconds and serves at most 64 connections at once, so a flood of half-open connections can no longer exhaust it.
- Pages are sent with a Content-Security-Policy and `X-Content-Type-Options: nosniff`. The IMS proxy no longer allows other websites to read it (no more `Access-Control-Allow-Origin: *`).
- The RainViewer tile host is only used when it is a plain https address.
- Rain sensors: every call to IMS, Open-Meteo and the Supervisor times out after 20 seconds, so one hung request can no longer stall the updates.

## 1.6.5

- New **Auto** base map: Street tiles by day, Dark tiles from sunset to sunrise, switching by itself on a page left open. Pick it in the Map buttons, with `map=auto` in the URL or with the Base map option.

## 1.6.4

- With the Latitude and Longitude options left blank, the map now opens on your Home Assistant Home location at zoom 10 (or your Zoom option), instead of the middle of Israel. A centre in the page URL or in the options still wins.
- OpenWeatherMap layers: tiles left blank after zooming or panning (over the per-minute call cap, or when OWM fails) are loaded again after 20-30 seconds. Above zoom 7 the layers scale up the zoom-7 tiles, so zooming uses cached tiles instead of new API calls.

## 1.6.3

- Small map tiles (dashboard cards up to 480 px tall) have a choice of timeline layouts through the new `tl=` URL parameter: `compact` (default: time beside the frame strip, buttons below), `stacked`, `row` (the old single row) or `minimal` (only ‹ ▶ ›). The Rain Radar Map card sets it with `timeline_layout:`.
- The frame time can be relative ("Now", "−10 min", "+20 min"), a clock time ("19:40") or the full date. Use the new `time=` parameter (`relative`, `time` or `date`). Tiles default to relative; the full page still shows the date. Hover the time for the full date.
- The frame time is no longer cut off when several layers are on. Layer tags show only when they fit whole.

## 1.6.2

- The page is now `index.html`. Links and dashboard embeds that use the old name (`rain-radar-combined-stable2.html`) are redirected to it, with their URL parameters kept.
- Security fix: the add-on's web server answered `HEAD` requests for any file in its folder, including `server.py`. `HEAD` now follows the same rules as `GET`.
- When IMS can't be reached, the rain nowcast logs `HTTP 502` instead of a confusing JSON error.
- Add-on options are read once at start-up.

## 1.6.1

- Internal clean-up, no change in behaviour. The page script is split into smaller files under `js/`, and the rain nowcast is one shared file used by both the page and the sensors.
- The page no longer serves `app.js`. If you saved a copy of the page or linked that file directly, use the add-on's page instead.

## 1.6.0

- The **Rain radar** sidebar panel is now available to every HA user, not only admins.
- `sensor.rain_radar_summary` has a new `addon` attribute (the add-on's slug). The new **Rain Radar Map** card in [rain-radar-card](https://github.com/Amir-Yu/rain-radar-card) reads it to show the radar map on a dashboard through HA's login. It needs no port 8443 or certificate and works for non-admin users.
- Small map tiles (up to 480 px tall and 420 px wide) hide the locate and refresh buttons and the layer tag, so the frame time stays readable.

## 1.5.5

- OpenWeatherMap layers make far fewer API calls. Each tile is one call, and every page load used to fetch all of them again. Tiles are now cached on the server and in the browser for 10 minutes, and the add-on makes at most `owm_rate_limit` calls per minute (default 25). Over the cap, tiles show empty for a minute. After a "too many requests" answer from OWM, it stops calling for 10 minutes.

## 1.5.4

- Timeline: my location, refresh radar, previous, play/pause, next and jump to latest are now one centered row in the timeline box. The side panel's action row is gone.
- Radar and forecast auto-refresh by how old the data is (checked every 30 s and when the tab comes back) instead of a 5-minute timer that browsers throttle in background tabs, so the map no longer gets stuck on a frame hours old. Hung requests time out after 20 s.

## 1.5.3

- Radar nowcast: rain in different parts of the country can now move in different directions (motion is estimated per ~30 km area instead of once for the whole radar image). Slightly better hits at every lead time in back-tests.

## 1.5.2

- `language: he` now also translates the sensor text: the summary headline, `detail`, `walk_windows` and the IMS place name. English text is unchanged.

## 1.5.1

- The dashboard card moved to its own HACS repository (Amir-Yu/rain-radar-card). The add-on no longer copies it into `/config/www` and no longer needs write access to the HA config folder.

## 1.5.0

- Lovelace card (`rain-radar-card`) and "Rain heads-up" notification blueprint.
- First public release: README, MIT license, repository metadata.

## 1.4.0

- Rain sensors published to Home Assistant via MQTT (or the REST API when there is no broker): raining, rain soon, rain starts/stops in, intensity, confidence, summary.
