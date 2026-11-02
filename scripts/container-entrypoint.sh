#!/bin/sh
# Runtime startup only: compilation already happened in the Docker builder stage.
# -e stops on a failed setup command; -u rejects unset shell variables.
set -eu

# Provision VAPID keys once in PUSH_DATA_DIR (normally the mounted /data volume).
# Subsequent starts retain the existing configuration and browser subscriptions.
node scripts/setup-push.mjs

# An operator-supplied Docker command replaces the default server command.
# exec replaces this shell so termination signals reach the application directly
# (or through Docker's init process when Compose init:true is enabled).
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

# "build" is the compiled application directory: Node runs build/index.js.
# This does not build source code or start a development server.
exec node build
