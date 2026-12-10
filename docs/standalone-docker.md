# Run it as a standalone Docker image

You don't need Home Assistant to use the radar map. The add-on is an ordinary Docker image (Python web server, plus Node for the sensor runner), so it runs on any machine with Docker: a NAS, a Raspberry Pi, a VPS or your laptop.

## What you get, and what you don't

| Feature | Standalone |
|---------|------------|
| Radar map and forecast panel (IMS, RainViewer, optional OpenWeatherMap) | Works |
| Options (`map`, `lat`, `lng`, `owm_api_key`, `archive_days`, ...) | Work, through an `options.json` file |
| Rain entities (`rain_radar_*`) | Not available. They are published to Home Assistant, which isn't there |
| Sidebar panel, Ingress login, the Rain Radar Map card | Home Assistant only |
| HTTPS option | Not needed: put a reverse proxy in front if you want TLS |

If you want the entities, use the [add-on](../README.md#install) instead.

## 1. Build the image

Straight from GitHub, no clone needed:

```sh
docker build -t israeli-weather-radar \
  "https://github.com/Amir-Yu/israeliWeather2day.git#main:ha-addon/israeli_weather"
```

Or from a clone of the repo:

```sh
git clone https://github.com/Amir-Yu/israeliWeather2day.git
docker build -t israeli-weather-radar israeliWeather2day/ha-addon/israeli_weather
```

The image is small (Alpine, Python 3.12 and Node). It builds for the machine you build on, so build it on the Raspberry Pi itself if that's where it will run.

## 2. Create the options file

Create a folder for the container's data and put an `options.json` in it:

```sh
mkdir -p ~/israeli-weather-data
cat > ~/israeli-weather-data/options.json <<'JSON'
{
  "sensors": false,
  "map": "auto",
  "lat": 32.08,
  "lng": 34.78,
  "zoom": 9
}
JSON
```

Two things matter here:

- **`"sensors": false` is needed.** Without it the sensor runner looks for Home Assistant, can't find it and retries in a loop, filling the log with errors. The map itself still works, but turn it off.
- **Set `lat` and `lng`.** In Home Assistant a blank position opens on your Home location. Standalone there is no Home, so the map would open on all of Israel.

Any other option from the [options table](../README.md#options) can go in the same file (`theme`, `rainviewer`, `ims`, `owm_api_key`, `owm_rate_limit`, `archive_days`, `extra_params`, ...). Options that only matter to Home Assistant (`sensors`-related ones, `https`, `home_lat`) are ignored.

## 3. Run it

```sh
docker run -d --name israeli-weather-radar \
  --restart unless-stopped \
  -p 8002:8002 \
  -v ~/israeli-weather-data:/data \
  israeli-weather-radar
```

Open <http://localhost:8002/> (or `http://<server-ip>:8002/` from another device on your network).

Check the logs if the page doesn't load:

```sh
docker logs israeli-weather-radar
```

You should see `Default params from add-on options: ...` and `Serving at http://localhost:8002/index.html`.

### Docker Compose

```yaml
services:
  israeli-weather-radar:
    build: https://github.com/Amir-Yu/israeliWeather2day.git#main:ha-addon/israeli_weather
    image: israeli-weather-radar
    container_name: israeli-weather-radar
    restart: unless-stopped
    ports:
      - "8002:8002"
    volumes:
      - ./data:/data        # holds options.json (and the radar archive, if enabled)
```

Then `docker compose up -d --build`.

## Using a different port

Change only the left side of the mapping: `-p 8080:8002` serves it on port 8080. The container always listens on 8002.

## Optional: OpenWeatherMap layers

Add your free key to `options.json`:

```json
"owm_api_key": "your-key",
"owm_rate_limit": 25
```

The key stays on the server: the browser only ever sees tiles. See the [options table](../README.md#options) for the rate limit.

## Optional: save radar frames

`"archive_days": 7` saves IMS radar frames to `/data/radar-archive` for 7 days (roughly 11 MB per rainy day). Because `/data` is a mounted folder, they survive container rebuilds.

## Updating

Options are read once at start-up, so restart after editing `options.json`:

```sh
docker restart israeli-weather-radar
```

To update to a newer version, rebuild the image and recreate the container:

```sh
docker build --no-cache -t israeli-weather-radar \
  "https://github.com/Amir-Yu/israeliWeather2day.git#main:ha-addon/israeli_weather"
docker rm -f israeli-weather-radar
# then run the docker run command from step 3 again
```

## Security

The page has no login. Keep the port on your LAN, or put a reverse proxy with authentication in front of it before exposing it to the internet. The data it fetches (IMS, RainViewer, Open-Meteo) is public; nothing private is sent from the container except your map position, rounded, to Open-Meteo, and your OpenWeatherMap key if you set one.

## Troubleshooting

- **Log full of "SUPERVISOR_TOKEN missing"**: `sensors` isn't `false` in `options.json`, or the file isn't mounted at `/data/options.json`.
- **Map opens on all of Israel**: `lat` and `lng` aren't set (or the file wasn't read; check the `Default params` line in the log).
- **Changes to `options.json` do nothing**: restart the container.
