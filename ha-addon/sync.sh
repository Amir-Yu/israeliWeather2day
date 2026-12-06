#!/bin/sh
# Copy the app into the add-on build folder, then (optionally) to Home Assistant.
#   ./sync.sh                      → refresh israeli_weather/app only
#   ./sync.sh <user>@<ha-host>     → also copy to /addons on HA and update/rebuild the add-on
#     (SSH add-on login with passwordless sudo, e.g. the Advanced SSH add-on; bump version in config.yaml first)
set -e
cd "$(dirname "$0")"
rm -rf israeli_weather/app && mkdir -p israeli_weather/app
cp ../server.py ../app.js ../rain-radar-combined-stable2.html israeli_weather/app/
mkdir -p israeli_weather/app/runner israeli_weather/app/tools
cp ../runner/*.js israeli_weather/app/runner/
cp ../tools/nowcast-core.js israeli_weather/app/tools/
if [ -d ../card ]; then mkdir -p israeli_weather/app/card && cp ../card/* israeli_weather/app/card/; fi
echo "Refreshed israeli_weather/app"
if [ -n "$1" ]; then
  COPYFILE_DISABLE=1 tar -C . -cf - israeli_weather | ssh "$1" 'sudo -n tar -C /addons -xf - && sudo -n chown -R root:root /addons/israeli_weather'
  ssh "$1" 'sudo -n -i sh -c "ha store reload; ha apps rebuild local_israeli_weather || ha apps update local_israeli_weather"' 2>&1 | grep -E "Error|completed"
  echo "Deployed to $1"
fi
