#!/bin/sh
# One container: the API in the foreground and the job worker beside it. Without the worker, queued and scheduled
# jobs never run online (the Google 30-day cleanup, signed PDF copies, follow-ups). If the worker stops it is
# started again after a pause; the API never waits for it.
# Each is started as one Node process (node --import tsx), not through npx: the npm and tsx wrapper processes cost
# about 100 MB each, and the container has 512 MB.
#
# The variant (set at image build, ROOFLINE_VARIANT) decides the mode. Settings given in the host's Environment tab
# always win: these are only defaults.
case "${ROOFLINE_VARIANT:-demo}" in
  production)
    export NODE_ENV="${NODE_ENV:-production}"
    ;;
  *)
    export NODE_ENV="${NODE_ENV:-development}"
    export DEMO_MODE="${DEMO_MODE:-1}"
    ;;
esac

export ROOF_3D_WORKERS="${ROOF_3D_WORKERS:-0}"

(
  while true; do
    node --max-old-space-size=110 --import tsx apps/worker/src/index.ts
    echo "[start] worker exited with $?; starting it again in 30 s"
    sleep 30
  done
) &
exec node --max-old-space-size=220 --import tsx apps/api/src/server.ts
