# Roofline API + worker + built web app in one image. Build from the repository root:
#   docker buildx build --platform linux/amd64 -f deploy/Dockerfile \
#     --build-arg VARIANT=demo --build-arg VITE_MAPTILER_KEY=... --build-arg VITE_GOOGLE_MAPS_KEY=... .
# VARIANT=demo        the hosted demo: DEMO_MODE=1, NODE_ENV=development (what the demo site runs today).
# VARIANT=production  a real deployment: NODE_ENV=production, no DEMO_MODE; the server refuses to start without the
#                     settings listed in docs/deploy.md (R2, TRUST_PROXY, ...).
# The two VITE_* keys are baked into the web bundle at build time (they are public map keys, restricted by
# domain at the provider). Leave one empty and the build prints a warning and that map feature is missing.
FROM node:22-slim
# resvg draws the ad and social cards with system fonts; the slim image has none.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY services ./services
COPY config ./config
COPY scripts ./scripts
COPY deploy/start.sh ./deploy/start.sh
ARG VARIANT=demo
ARG VITE_MAPTILER_KEY=
ARG VITE_GOOGLE_MAPS_KEY=
# The demo has no licensed imagery, so without a MapTiler key it falls back to OpenStreetMap streets and Esri aerial
# photos (the same fallback `npm run demo` uses). A real deployment never uses that fallback.
ARG VITE_MAP_TILES=
ARG VITE_MAP_IMAGERY=
RUN test "$VARIANT" = demo -o "$VARIANT" = production || (echo "VARIANT must be demo or production" >&2; exit 1)
RUN npm ci --workspaces --include-workspace-root \
 && if [ "$VARIANT" = demo ] && [ -z "$VITE_MAPTILER_KEY" ]; then export VITE_MAP_TILES="${VITE_MAP_TILES:-osm}" VITE_MAP_IMAGERY="${VITE_MAP_IMAGERY:-aerial}"; fi \
 && VITE_MAPTILER_KEY="$VITE_MAPTILER_KEY" VITE_GOOGLE_MAPS_KEY="$VITE_GOOGLE_MAPS_KEY" npm run build:web
ENV ROOFLINE_VARIANT=$VARIANT HOST=0.0.0.0 PORT=10000 WEB_DIST_DIR=apps/web/dist
EXPOSE 10000
CMD ["sh","deploy/start.sh"]
