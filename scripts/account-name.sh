#!/bin/sh
# Prints the name of whoever this computer's account belongs to, as the system has it: the full one, or the short one it
# logs in with. Cell runs this when the app opens, see app.json, and so does `npm start`.
name=$(id -F 2>/dev/null) || name=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f5 | cut -d, -f1)
[ -n "$name" ] || name=$(id -un)
printf '%s\n' "$name"
