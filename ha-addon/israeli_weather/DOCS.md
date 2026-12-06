# Israeli Weather Radar

Rain radar map in the sidebar, plus rain entities for Home Assistant.

## Setup

1. Start the add-on and turn on "Show in sidebar".
2. Optional: set `owm_api_key` (free OpenWeatherMap key) for the extra layers.
3. For the rain entities, keep `sensors` on. They use MQTT when a broker is available, otherwise the REST API. Set `home_lat` / `home_lon` or leave blank for your Home location.

## Entities

`binary_sensor.rain_radar_raining`, `binary_sensor.rain_radar_rain_soon`, and sensors for minutes until rain starts / stops, intensity, forecast confidence and a rain summary (attributes: `detail`, `walk_windows`, `slots`, `source`, `updated`, `ims`). They update every 5 minutes.

`soon_lead_min` and `soon_confidence` control when "rain soon" turns on. `language` (`en` / `he`) sets the entity names only; headline and detail text stay English.

**How confidence works.** Confidence is the share of the radar echo at the predicted start time (0-100%). Predictions that come only from the forecast model (no radar echo, for example beyond the radar horizon or when radar is down) get a fixed 30%. With the default `soon_confidence` of 50, `rain_soon` therefore fires only from radar. Lower `soon_confidence` to 30 or less to also get model-based heads-ups. `starts_in` is 0 only while it is raining.

**Recorder tip.** `sensor.rain_radar_summary` carries large attributes (about 4 KB every 5 minutes). Exclude it from the recorder to keep the database small:

```yaml
recorder:
  exclude:
    entities:
      - sensor.rain_radar_summary
```

The read-write `homeassistant_config` mapping is only used to copy the card into `www/`.

## Card

The add-on copies the card to `/config/www/rain-radar/rain-radar-card.js` on start. Add it as a dashboard resource (`/local/rain-radar/rain-radar-card.js`, type JavaScript module), then:

```yaml
type: custom:rain-radar-card
entity: sensor.rain_radar_summary
```

Optional: `title`, `show_current`, `show_hourly`, `show_bars`.

## Data sources

While the add-on runs: IMS about 1 radar list plus 1-2 radar PNGs per 5 minutes (two after a restart), the town forecast per 30 minutes and the town list per 24 hours; Open-Meteo 1 request per 5 minutes with your Home latitude/longitude rounded to 3 decimals (about 100 m). With the map open, your browser also loads map tiles and radar (IMS via the add-on's proxy), RainViewer and Open-Meteo. OpenWeatherMap only if you set `owm_api_key`.

Credits: Israel Meteorological Service, Open-Meteo, RainViewer, OpenWeatherMap, Leaflet.

## Notes

- Radar frames are 5-10 minutes old. For 1-5 minute reactions use a local rain sensor.
- The HTTPS port 8443 has no Home Assistant login: keep it on your LAN.

Full documentation, the blueprint and the card source: https://github.com/Amir-Yu/israeliWeather2day
