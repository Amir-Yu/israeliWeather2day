# Blueprints

Two Home Assistant automation blueprints that send a phone notification, using the entities the Israeli Weather Radar add-on publishes:

- [Rain heads-up](#rain-heads-up): shortly before rain arrives.
- [Weather warning heads-up](#weather-warning-heads-up): when IMS issues or raises a weather warning for your area.

Both need Home Assistant 2024.8 or newer, and both share the same hour-range and silent-mode options.

## Rain heads-up

[![Import blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fraw.githubusercontent.com%2FAmir-Yu%2FisraeliWeather2day%2Fmain%2Fblueprints%2Fautomation%2Frain_heads_up.yaml)

Source: [blueprints/automation/rain_heads_up.yaml](../blueprints/automation/rain_heads_up.yaml). Needs Home Assistant 2024.8 or newer.

### What it does

- Sends a **"Rain soon"** notice when the rain-soon sensor turns on. At most one every 30 minutes (the sensor must have been off for 30+ minutes).
- Optionally sends a **"Rain stopped"** notice when the raining sensor turns off. Never throttled.
- Can be limited to an **hour range** and muted with a **silent-mode switch** (below).

The message is the summary sensor's state (the headline) plus its `detail` attribute.

### Inputs

| Input | Default | Meaning |
|---|---|---|
| Rain soon sensor | `binary_sensor.rain_radar_rain_soon` | Triggers the "rain soon" notice. |
| Raining sensor | `binary_sensor.rain_radar_raining` | Triggers the "rain stopped" notice. |
| Summary sensor | `sensor.rain_radar_summary` | Source of the message text. |
| Notify services | `notify.notify` | Notify actions to call, one entry per phone, for example `notify.mobile_app_<phone>`. |
| Also notify when rain stops | off | Enables the "rain stopped" notice. |
| Only notify within an hour range | off | Enables the range below. |
| From | `07:00:00` | Start of the range. |
| Until | `22:00:00` | End of the range. |
| Silent mode switch (optional) | empty | An `input_boolean`. |

If you changed the add-on's entity names (for example with `language: he`), point the three sensor inputs at the actual entities.

### Hour range

Turn on "Only notify within an hour range" and set From and Until.

- A range may cross midnight, for example From `18:00` to Until `06:00`.
- Notices that would fire outside the range are **dropped, not delayed**. If rain starts at 23:00 and the range ends at 22:00, you get nothing.
- Applies to both "rain soon" and "rain stopped".
- A dropped "rain soon" notice does not count towards the 30-minute throttle.

### Silent mode

Create an `input_boolean` (Settings, Devices & services, Helpers, Toggle) and select it as the Silent mode switch. While it is **on**, no notifications are sent, for either notice. Put it on a dashboard to mute rain alerts for a while. Leave the input empty to never mute.

Silent mode mutes completely. It does not send a quiet notification without sound.

### Notes

- Calls notify **actions** by name, not notify entities.
- The automation runs in `single` mode, so overlapping runs are ignored.
- The radar data is 5-10 minutes old when it arrives; see "Known limits" in the [README](../README.md#known-limits).

## Weather warning heads-up

Sends a phone notification when the Israel Meteorological Service (IMS) issues a new weather warning for your area, or raises one. It uses the warning sensor the add-on publishes.

[![Import blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fraw.githubusercontent.com%2FAmir-Yu%2FisraeliWeather2day%2Fmain%2Fblueprints%2Fautomation%2Fweather_warning.yaml)

Source: [blueprints/automation/weather_warning.yaml](../blueprints/automation/weather_warning.yaml). Needs Home Assistant 2024.8 or newer, and the add-on's warning entities (`sensor.rain_radar_warning_summary`).

### What it does

- Sends a notification for each warning that is **new** since the last update: a new type of warning, or the same one raised to a higher level (for example yellow to orange).
- Ignores warnings below the **lowest level** you choose.
- Does **not** repeat a warning that is already in force, and does not announce that warnings ended or that the headline got shorter.
- Does not announce warnings that were already in force when Home Assistant or the add-on restarted.

The title is the warning ("Orange Warning: High Sea Swimming Danger"), or "2 new weather warnings". The message has each warning's end time and IMS's own text, unchanged. Warnings come from the IMS website: see the [README](../README.md#entities) for how fresh they are and what "stale" means.

### Inputs

| Input | Default | Meaning |
|---|---|---|
| Warning summary sensor | `sensor.rain_radar_warning_summary` | Its `warnings` attribute is compared before and after each change. |
| Lowest level to notify | Orange and above | Yellow and above, Orange and above, or Red only. |
| Notify services | `notify.notify` | Notify actions to call, one entry per phone, for example `notify.mobile_app_<phone>`. |
| Only notify within an hour range | off | Enables the range below. |
| From / Until | `07:00:00` / `22:00:00` | The range. It may cross midnight. |
| Silent mode switch (optional) | empty | An `input_boolean`. While on, nothing is sent. |

### Notes

- Notices outside the hour range are **dropped, not delayed**. For a red warning you may prefer no range at all.
- Calls notify **actions** by name, not notify entities.
- IMS warnings are for your nearest IMS town, and coastal towns also get the sea warnings. A warning that covers only a region IMS does not link to your town will not appear.
- If you changed the add-on's entity names, point the input at the actual entity.
