#!/bin/sh
# Install the dashboard card (if shipped and /homeassistant is mapped), start the rain runner, then the web server.
if [ -f /app/card/rain-radar-card.js ] && [ -d /homeassistant ]; then
  mkdir -p /homeassistant/www/rain-radar
  cp /app/card/rain-radar-card.js /homeassistant/www/rain-radar/
fi
# Runner loop: exit 0 means nothing to do (stop looping); non-zero backs off 10 s -> 300 s,
# resetting after a run that lasted more than 10 minutes.
(
  delay=10
  while true; do
    start=$(date +%s)
    node /app/runner/main.js
    rc=$?
    [ "$rc" -eq 0 ] && break
    ran=$(( $(date +%s) - start ))
    [ "$ran" -gt 600 ] && delay=10
    sleep "$delay"
    delay=$(( delay * 2 > 300 ? 300 : delay * 2 ))
  done
) &
exec python3 /app/server.py
