#!/bin/sh
# Copy the add-on to Home Assistant's /addons and rebuild it (for testing before a release).
#   ./deploy.sh <user>@<ha-host>
#   (SSH add-on login with passwordless sudo, e.g. the Advanced SSH add-on; bump version in config.yaml first)
# The app's only copy lives in israeli_weather/app/, so there is nothing to sync before this.
set -e
cd "$(dirname "$0")"
[ -n "$1" ] || { echo "usage: $0 <user>@<ha-host>" >&2; exit 1; }
COPYFILE_DISABLE=1 tar -C . --exclude='__pycache__' --exclude='.env' --exclude='radar-archive' --exclude='.DS_Store' \
  -cf - israeli_weather | ssh "$1" 'sudo -n tar -C /addons -xf - && sudo -n chown -R root:root /addons/israeli_weather'
ssh "$1" 'sudo -n -i sh -c "ha store reload; ha apps rebuild local_israeli_weather || ha apps update local_israeli_weather"' 2>&1 | grep -E "Error|completed"
echo "Deployed to $1"
