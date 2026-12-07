# Changelog

## 1.5.2

- `language: he` now also translates the sensor text: the summary headline, `detail`, `walk_windows` and the IMS place name. English text is unchanged.

## 1.5.1

- The dashboard card moved to its own HACS repository (Amir-Yu/rain-radar-card). The add-on no longer copies it into `/config/www` and no longer needs write access to the HA config folder.

## 1.5.0

- Lovelace card (`rain-radar-card`) and "Rain heads-up" notification blueprint.
- First public release: README, MIT license, repository metadata.

## 1.4.0

- Rain sensors published to Home Assistant via MQTT (or the REST API when there is no broker): raining, rain soon, rain starts/stops in, intensity, confidence, summary.
