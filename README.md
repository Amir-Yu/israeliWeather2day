# Israeli Weather Radar

A Home Assistant add-on for Israel: a rain radar map in the HA sidebar, plus a rain nowcast published as Home Assistant entities, two Lovelace cards and a notification blueprint.

- **Radar map** in the sidebar (via Ingress, no extra port or certificate): IMS radar, RainViewer, IMS forecast, optional OpenWeatherMap layers. Street, satellite and dark base maps, plus **Auto** (street by day, dark from sunset to sunrise). It opens on your Home Assistant home location.
- **Rain entities**: raining now, rain soon, minutes until rain starts or stops, intensity, confidence and a text summary. Plus official **IMS weather warnings** and the **hourly rain forecast** for your town.
- **Lovelace cards** ([separate repo](https://github.com/Amir-Yu/rain-radar-card), one HACS install):
  - **Rain Radar**: the nowcast on any dashboard.
  - **Rain Radar Map**: the live radar map in a dashboard tile, through HA's login, for every user (admin or not).
- **Blueprint** that sends a phone notification shortly before rain arrives.
- Hebrew or English entity names and sensor text (`language` option).

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/R5W72C4HNU)

![Radar map with IMS and RainViewer layers over Israel](docs/images/map-desktop.jpg)

<table><tr>
<td width="68%"><img src="docs/images/forecast-desktop.jpg" alt="Forecast panel: current conditions, rain prediction, dry breaks, rain bars and hourly forecast"></td>
<td width="32%"><img src="docs/images/forecast-mobile.jpg" alt="The same forecast on a phone"></td>
</tr></table>

*The radar map in the HA sidebar, the forecast panel with the rain prediction, and the same on a phone.*

<table><tr>
<td width="68%"><img src="docs/images/map-dark.jpg" alt="Dark base map with the radar controls: Street, Satellite, Dark and Auto"></td>
<td width="32%"><img src="docs/images/map-tile.jpg" alt="The map as a small dashboard tile with the compact timeline"></td>
</tr></table>

*The dark base map and the new Auto choice, and the map as a small dashboard tile with the compact timeline.*

## Install

[![Add repository to my Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FAmir-Yu%2FisraeliWeather2day)

Or add it by hand: Settings, Add-ons, Add-on Store, three-dot menu, Repositories, then add
`https://github.com/Amir-Yu/israeliWeather2day`. Install **Israeli Weather Radar**, start it and turn on "Show in sidebar".

No Home Assistant? The radar map also runs as a plain Docker container: see [docs/standalone-docker.md](docs/standalone-docker.md). (The rain entities need Home Assistant.)

## Options

| Option | Default | What it does |
|--------|---------|--------------|
| `theme`, `map`, `lat`, `lng`, `zoom` | blank | Initial look and map position. `map` is `street`, `satellite`, `dark` or `auto` (street by day, dark at night). Blank `lat`/`lng` opens on your Home Assistant home location (zoom 10) |
| `rainviewer`, `ims`, `composite` | blank | Radar layers on/off |
| `play` | blank | Start the animation playing |
| `city` | blank | Forecast place: `auto` (nearest) or an IMS location id (1 Jerusalem, 3 Haifa, 31 Eilat) |
| `extra_params` | blank | Extra page URL params, for example `tools=0&timeline=0&embed=1` |
| `owm_api_key` | blank | Optional free OpenWeatherMap key for the OWM rain/cloud layers. It stays on the server |
| `owm_rate_limit` | `25` | Most OpenWeatherMap tile calls per minute from this add-on. Each map tile is one call; the free plan blocks the key above 60 per minute, so keep the total of everything using the key under 60. Tiles are cached for 10 minutes |
| `archive_days` | blank | Save IMS radar frames to the add-on's data folder for N days (roughly 11 MB per rainy day). Blank or 0 is off |
| `https`, `certfile`, `keyfile` | `false` | Serve the page on port 8443 with a certificate from `/ssl`, for dashboard Webpage cards. There is no HA login on this port, so keep it LAN-only. The Rain Radar Map card doesn't need it |
| `sensors` | `true` | Publish the rain entities to Home Assistant |
| `home_lat`, `home_lon` | blank | Location for the sensors. Blank uses the Home Assistant home location |
| `soon_lead_min` | `15` | How many minutes ahead "rain soon" looks (1-120) |
| `soon_confidence` | `50` | Minimum confidence in percent for "rain soon" (0-100) |
| `language` | `en` | `en` or `he`: language of the entity names |

Precedence for the page settings: URL params, then these options, then what the page saved.

## Entities

Published through MQTT (auto-discovered) when an MQTT broker is available, otherwise through the Home Assistant REST API.

| Entity | State |
|--------|-------|
| `binary_sensor.rain_radar_raining` | on while it is raining at your location |
| `binary_sensor.rain_radar_rain_soon` | on when rain is expected within `soon_lead_min` minutes at `soon_confidence` or higher |
| `sensor.rain_radar_starts_in` | minutes until rain starts (0 while raining) |
| `sensor.rain_radar_stops_in` | minutes until the rain stops |
| `sensor.rain_radar_intensity` | `none`, `light`, `moderate` or `heavy` |
| `sensor.rain_radar_confidence` | percent |
| `sensor.rain_radar_summary` | one-line headline. Attributes: `detail`, `walk_windows`, `slots`, `source`, `updated`, `ims` |
| `sensor.rain_radar_warning_level` | `none`, `yellow`, `orange` or `red`: the worst official IMS warning in force for your nearest IMS town (a coastal town also gets the sea warnings) |
| `sensor.rain_radar_warning_summary` | headline of the worst warning, e.g. "Orange Warning: High Sea" (+ number of others), or "No active warnings". Attributes: `count`, `warnings` (type, severity, `from`, `to`, and IMS's own title and text), `place`, `stale`, `source` |
| `sensor.rain_radar_rain_next_6h` | mm of rain in the next 6 hours, from the IMS hourly forecast. Attributes: `hourly` (24 hours of `time`, `mm`, `chance`), `place`, `source` |
| `sensor.rain_radar_rain_chance_6h` | highest IMS rain chance (%) in the next 6 hours |

The forecast panel shows the same warnings as a banner and the rain chance for each hour.

The warning and rain-by-hour entities are model and warning data from the [Israel Meteorological Service](https://ims.gov.il), shown with their wording unchanged. Warnings are checked every 10 minutes; if IMS can't be reached the last answer is kept (`stale: true`) for up to 3 hours, then the entities become unknown. The hourly rain is a forecast, not the radar: `starts_in` and `raining` stay radar-based.

All entities belong to one device, "Rain radar". The IDs are `<domain>.rain_radar_<key>` with the keys `raining`, `rain_soon`, `starts_in`, `stops_in`, `intensity`, `confidence`, `summary`, `warning_level`, `warning_summary`, `rain_next_6h` and `rain_chance_6h`, whatever the `language` setting.

**How the prediction works.** A short, plain-language explanation of the radar nowcast (motion tracking, the model fallback, accuracy and limits) is in [docs/how-the-prediction-works.md](docs/how-the-prediction-works.md).

**How confidence works.** Confidence is the share of the radar echo at the predicted start time (0-100%). Predictions that come only from the forecast model (no radar echo, for example beyond the radar horizon or when radar is down) get a fixed 30%. With the default `soon_confidence` of 50, `rain_soon` therefore fires only from radar. Lower `soon_confidence` to 30 or less to also get model-based heads-ups. `starts_in` is 0 only while it is raining.

**Recorder tip.** `sensor.rain_radar_summary` carries large attributes (about 4 KB every 5 minutes), and `sensor.rain_radar_rain_next_6h` about 2 KB. Exclude them from the recorder to keep the database small:

```yaml
recorder:
  exclude:
    entities:
      - sensor.rain_radar_summary
      - sensor.rain_radar_rain_next_6h
```

The add-on recomputes every 5 minutes (at minute 1, 6, 11, ... past the hour, plus 30 seconds), when a new radar frame is out. The IMS forecast is cached for 30 minutes.

## Lovelace cards

The dashboard cards live in their own repository, **[Amir-Yu/rain-radar-card](https://github.com/Amir-Yu/rain-radar-card)**, and installs through HACS like any other card:

[![Open in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Amir-Yu&repository=rain-radar-card&category=plugin)

Or in HACS: three-dot menu, **Custom repositories**, add `https://github.com/Amir-Yu/rain-radar-card` as type **Dashboard**, then **Download**. HACS registers the dashboard resource for you. Then add the card:

```yaml
type: custom:rain-radar-card
entity: sensor.rain_radar_summary
```

Options (`title`, `show_current`, `show_hourly`, `show_bars`) are in the card's README.

The same download also has the **Rain Radar Map** card: the live radar map in a dashboard tile, loaded through HA's login (no port 8443, works for non-admin users). It needs add-on 1.6.0 or newer:

```yaml
type: custom:rain-radar-map-card
```

Small tiles have a choice of timeline layouts (`timeline_layout`) and frame-time styles (`time_format`), from add-on 1.6.3. See the card's README.

<p>
<img src="docs/images/card-light.png" alt="Rain Radar Card, light theme" width="300">
<img src="docs/images/card-dark.png" alt="Rain Radar Card, dark theme: rain headline, 6-hour rain bars, walk windows, current conditions and next hours" width="300">
</p>
<img src="docs/images/map-card.png" alt="Rain Radar Map card: the radar map in a dashboard tile" width="480">

## Blueprint

[![Import blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fraw.githubusercontent.com%2FAmir-Yu%2FisraeliWeather2day%2Fmain%2Fblueprints%2Fautomation%2Frain_heads_up.yaml)

"Rain heads-up" sends a notification when `rain_soon` turns on (at most one every 30 minutes), and optionally when the rain stops. It can be limited to an hour range and muted with a silent-mode switch. See the [blueprint guide](docs/blueprint.md) for all inputs and details.

[![Import blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fraw.githubusercontent.com%2FAmir-Yu%2FisraeliWeather2day%2Fmain%2Fblueprints%2Fautomation%2Fweather_warning.yaml)

"Weather warning heads-up" sends a notification when IMS issues a new warning for your area, or raises one, at or above the level you choose (yellow, orange or red). It has the same hour range and silent-mode options. See the [blueprint guide](docs/blueprint.md#weather-warning-heads-up).

## Known limits

- With `language: he` the sensor text (summary, detail, walk windows, place name) is in Hebrew. The `intensity` states (`none`/`light`/`moderate`/`heavy`) stay English because automations match on them.
- Radar frames are 5-10 minutes old when they arrive. For actions that need to react within 1-5 minutes, use a local rain sensor.
- One location only (your Home location, or `home_lat`/`home_lon`).
- The blueprint calls notify actions by name (for example `notify.mobile_app_<phone>`), not notify entities.

## Data sources and request budget

Per install, while the add-on runs (no browser needed):

- **IMS**: about 1 radar list request plus 1-2 radar PNGs every 5 minutes (two after an add-on restart, because the nowcast also loads an older comparison frame), the town forecast once per 30 minutes, and the town list once per 24 hours.
- **Open-Meteo**: 1 request every 5 minutes. It carries your Home latitude and longitude rounded to 3 decimals (about 100 m). Nothing else is sent: no names, no tokens.

While the map page is open, your browser also loads map tiles and radar images (IMS goes through the add-on's `/proxy-ims`), and calls RainViewer and Open-Meteo. OpenWeatherMap is used only if you set `owm_api_key`, and the key stays on the add-on server.

Credits: [Israel Meteorological Service](https://ims.gov.il) (radar and forecast), [RainViewer](https://www.rainviewer.com), [Open-Meteo](https://open-meteo.com), [OpenWeatherMap](https://openweathermap.org) (optional layers), [Leaflet](https://leafletjs.com) and the map tile providers. This project is not affiliated with any of them; check their terms before heavy use.

Source of the radar images, forecasts and warnings: the Israel Meteorological Service (IMS), https://ims.gov.il. IMS is not liable for this information or its use, and is not a party to its publication.

## Contributing

Developer notes are in [NOTES.md](NOTES.md). Run the tests with `node --test tests/`.

Home Assistant builds the add-on from `ha-addon/israeli_weather/` only, so the app's code lives in `ha-addon/israeli_weather/app/` (there is no other copy). Run it locally from the repo root with `python3 ha-addon/israeli_weather/app/server.py`.

## Support

This is a free hobby project. If it keeps you dry, you can buy me a coffee:

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/R5W72C4HNU)

## License

[MIT](LICENSE)
