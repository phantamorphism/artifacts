#!/bin/sh
# Cell starts this beside the app, with the path of a Unix socket, see app.json. It is the helper that runs
# Claude Code and Codex for the chat, from the chat component. An app that was opened from the desktop has a short PATH, so it looks for Node itself.
# Without one the app is as good as before, only without those two. So it says "ready" anyway, and waits for the end.
for bin in "" /opt/homebrew/bin/ /usr/local/bin/ "$HOME/.local/bin/" "$HOME/.volta/bin/" "$HOME"/.nvm/versions/node/*/bin/ "$HOME"/.local/share/fnm/node-versions/*/installation/bin/ "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/; do
  node="${bin}node"
  command -v "$node" >/dev/null 2>&1 && "$node" -e 'process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)' 2>/dev/null || continue
  helper="$(dirname "$0")/../node_modules/chat-component/helper/helper.mjs"
  [ -f "$helper" ] && exec "$node" "$helper" --socket "$1"
done
echo "No Node 22 or later here, or npm ci hasn't run, so Claude Code and Codex can't answer in the chat." >&2
echo ready
exec cat >/dev/null
