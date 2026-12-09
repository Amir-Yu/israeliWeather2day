# How the rain prediction works

A plain-language look at how the add-on decides "rain in 20 minutes". It is a *nowcast*: a very short-range forecast made from the radar itself, not a weather model. For the code-level details see [NOTES.md](../NOTES.md).

## The idea in one paragraph

Rain on the radar moves. Take the latest radar picture and an older one, work out which way and how fast the rain moved between them, then assume it keeps moving the same way. Look "upwind" of your home: whatever is there now will be over you in a while. That is the whole trick. It works well for the next hour and then falls apart, because rain also grows, shrinks and appears out of nowhere, which radar-tracking cannot foresee.

## Step by step

### 1. Get two radar pictures
Every 5 minutes the Israel Meteorological Service (IMS) publishes a new radar image. The add-on downloads the latest one and an older one (10 to 25 minutes back). If IMS publishes the same picture twice, the duplicate is skipped.

Each image is shrunk to a grid of about 470 x 470 cells, roughly 1.3 km per cell. Each cell's colour is turned into a rough rain rate (light blue is about 1 mm/h, green about 4, yellow about 12, red about 30). A cell with any rain counts as "echo".

### 2. Measure how the rain moved
The add-on slides the old picture over the new one in every direction and picks the shift where the rain shapes overlap best. That shift, divided by the time between the pictures, is the wind that is carrying the rain: for example "east-north-east at 57 km/h".

One shift for the whole country is too crude, because showers in the north and the south can move differently. So the grid is also cut into blocks of about 30 km. A block with enough rain gets its own shift, allowed to differ only a little from the overall one. Blocks without rain borrow the overall motion, and neighbouring blocks are smoothed so the arrows don't jump around.

### 3. Look upwind of your home
For "rain in L minutes" the add-on starts at your location and walks *backwards* along the motion arrows for L minutes. The spot it reaches is where today's rain will come from. It then checks the radar around that point:

- the area checked grows with the lead time (about 2 cells wide for a short lead, 5 for an hour), because the further ahead, the less sure the exact position is;
- if at least 30% of that area has rain, the slot is called **wet**, otherwise **dry**.

This is repeated for each 5-minute slot up to one hour ahead.

### 4. Beyond the radar: the weather model
After about an hour, radar tracking is no better than a guess. From there the add-on uses [Open-Meteo](https://open-meteo.com)'s 15-minute precipitation forecast, which is a computer weather model. For Israel it is smoothed from hourly models, so it knows "a wet afternoon" but not "starting at 16:20".

It also covers for radar when the radar image is unavailable. These slots are drawn hatched on the card (radar slots are solid).

### 5. Turn slots into answers
Once there is a row of wet/dry slots, the rest is bookkeeping:

| You see | How it is decided |
|---|---|
| `raining` | the current slot is wet |
| `starts_in` | minutes until the first wet slot |
| `stops_in` | minutes until it has been dry for at least 30 minutes |
| `intensity` | `light` under 2.5 mm/h, `moderate` under 10, `heavy` above |
| `confidence` | for radar-based slots, the share of the area around the source point that had echo (0 to 100%). Model-only slots get a fixed 30% |
| `rain_soon` | rain starts within `soon_lead_min` minutes and confidence is at least `soon_confidence` |
| walk windows | the first dry stretch of at least 15 minutes, and the first of at least 60 minutes |

Because model-only slots get 30% and the default `soon_confidence` is 50, `rain_soon` normally fires only on radar evidence. Lower the setting to 30 if you want early heads-ups from the model too.

## How good is it?

It was scored against the radar itself, using the saved radar frames: at each moment, predict the next hour for about 600 spots across Israel, then compare with what the radar showed. In a re-check over about 26 hours (308 forecast times), among spots where rain was predicted or happened:

| Lead time | This nowcast | "Rain stays where it is" |
|---|---|---|
| up to 15 min | 70% | 54% |
| 30 min | 63% | 44% |
| 45 min | 56% | 45% |
| 60 min | 51% | 44% |

Read this as: clearly better than doing nothing, getting weaker with every minute. It was tested on only a couple of days, so treat the numbers as a rough guide, not a promise. The scoring tool is in the repo (`node tools/nowcast-eval.js`), and the add-on can save radar frames (`archive_days`) so you can score your own region.

## What it cannot do

- **No growth or decay.** A storm cell is assumed to keep its size. Cells that die before reaching you cause false alarms, which is the main weakness along the Tel Aviv coast beyond about 30 minutes.
- **No new rain.** Showers that form from nothing, right above you, are only seen once they are on the radar.
- **Radar delay.** An image is already 5 to 10 minutes old when it arrives.
- **Edges of the radar.** Far south (Eilat, for example) the radar is weak and may show dry when it isn't.
- **Light drizzle** may be too weak for the radar to show at all.

For decisions that need an answer within a couple of minutes, use a local rain sensor. For "should I take the dog out now or in 40 minutes", this is the sweet spot.
