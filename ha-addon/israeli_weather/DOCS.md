# Israeli Weather Radar

Rain radar map in the sidebar, plus rain entities for Home Assistant.

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/R5W72C4HNU)

## Setup

1. Start the add-on and turn on "Show in sidebar".
2. Optional: set `owm_api_key` (free OpenWeatherMap key) for the extra layers. Each map tile is one API call; the add-on caches tiles for 10 minutes and makes at most `owm_rate_limit` calls per minute (default 25). Over that, tiles show empty for a minute. If another app uses the same key, keep the total under the free plan's 60 per minute.
3. The map opens on your Home Assistant home location. The Base map option (or the buttons on the map) can be `auto`: street by day, dark from sunset to sunrise.
4. For the rain entities, keep `sensors` on. They use MQTT when a broker is available, otherwise the REST API. Set `home_lat` / `home_lon` or leave blank for your Home location.

## Entities

`binary_sensor.rain_radar_raining`, `binary_sensor.rain_radar_rain_soon`, and sensors for minutes until rain starts / stops, intensity, forecast confidence and a rain summary (attributes: `detail`, `walk_windows`, `slots`, `source`, `updated`, `ims`). They update every 5 minutes.

`soon_lead_min` and `soon_confidence` control when "rain soon" turns on. `language` (`en` / `he`) sets the language of the entity names, the summary headline, the `detail` and `walk_windows` text, and the IMS place name.

**How confidence works.** Confidence is the share of the radar echo at the predicted start time (0-100%). Predictions that come only from the forecast model (no radar echo, for example beyond the radar horizon or when radar is down) get a fixed 30%. With the default `soon_confidence` of 50, `rain_soon` therefore fires only from radar. Lower `soon_confidence` to 30 or less to also get model-based heads-ups. `starts_in` is 0 only while it is raining.

**Recorder tip.** `sensor.rain_radar_summary` carries large attributes (about 4 KB every 5 minutes), and `sensor.rain_radar_rain_next_6h` about 2 KB. Exclude them from the recorder to keep the database small:

```yaml
recorder:
  exclude:
    entities:
      - sensor.rain_radar_summary
      - sensor.rain_radar_rain_next_6h
```

## Card

Install **Rain Radar Card** with HACS from https://github.com/Amir-Yu/rain-radar-card (custom repository, type Dashboard), then:

```yaml
type: custom:rain-radar-card
entity: sensor.rain_radar_summary
```

For the radar map in a dashboard tile (any user, no port 8443), add the **Rain Radar Map** card from the same download:

```yaml
type: custom:rain-radar-map-card
```

The add-on's sidebar panel is available to every HA user, not only admins.

## Data sources

While the add-on runs: IMS about 1 radar list plus 1-2 radar PNGs per 5 minutes (two after a restart), the town forecast per 30 minutes and the town list per 24 hours; Open-Meteo 1 request per 5 minutes with your Home latitude/longitude rounded to 3 decimals (about 100 m). With the map open, your browser also loads map tiles and radar (IMS via the add-on's proxy), RainViewer and Open-Meteo. OpenWeatherMap only if you set `owm_api_key`.

Credits: Israel Meteorological Service, Open-Meteo, RainViewer, OpenWeatherMap, Leaflet.

Source of the radar images, forecasts and warnings: the Israel Meteorological Service (IMS), https://ims.gov.il. IMS is not liable for this information or its use, and is not a party to its publication.

## Notes

- Radar frames are 5-10 minutes old. For 1-5 minute reactions use a local rain sensor.
- The HTTPS port 8443 has no Home Assistant login: keep it on your LAN.

If this add-on is useful to you, you can support it on [Ko-fi](https://ko-fi.com/R5W72C4HNU).

Full documentation and the blueprint: https://github.com/Amir-Yu/israeliWeather2day
