# Rain heads-up blueprint

A Home Assistant automation blueprint that sends a phone notification shortly before rain arrives, using the entities the Israeli Weather Radar add-on publishes.

[![Import blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fraw.githubusercontent.com%2FAmir-Yu%2FisraeliWeather2day%2Fmain%2Fblueprints%2Fautomation%2Frain_heads_up.yaml)

Source: [blueprints/automation/rain_heads_up.yaml](../blueprints/automation/rain_heads_up.yaml). Needs Home Assistant 2024.8 or newer.

## What it does

- Sends a **"Rain soon"** notice when the rain-soon sensor turns on. At most one every 30 minutes (the sensor must have been off for 30+ minutes).
- Optionally sends a **"Rain stopped"** notice when the raining sensor turns off. Never throttled.
- Can be limited to an **hour range** and muted with a **silent-mode switch** (below).

The message is the summary sensor's state (the headline) plus its `detail` attribute.

## Inputs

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

## Hour range

Turn on "Only notify within an hour range" and set From and Until.

- A range may cross midnight, for example From `18:00` to Until `06:00`.
- Notices that would fire outside the range are **dropped, not delayed**. If rain starts at 23:00 and the range ends at 22:00, you get nothing.
- Applies to both "rain soon" and "rain stopped".
- A dropped "rain soon" notice does not count towards the 30-minute throttle.

## Silent mode

Create an `input_boolean` (Settings, Devices & services, Helpers, Toggle) and select it as the Silent mode switch. While it is **on**, no notifications are sent, for either notice. Put it on a dashboard to mute rain alerts for a while. Leave the input empty to never mute.

Silent mode mutes completely. It does not send a quiet notification without sound.

## Notes

- Calls notify **actions** by name, not notify entities.
- The automation runs in `single` mode, so overlapping runs are ignored.
- The radar data is 5-10 minutes old when it arrives; see "Known limits" in the [README](../README.md#known-limits).
