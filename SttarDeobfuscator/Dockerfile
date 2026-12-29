FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV PORT=10000
ENV ENGINE_DIR=/opt/luraph
ENV PYTHON_BIN=python3
ENV HOME=/home/node
ENV WINEPREFIX=/home/node/.wine
ENV WINEDEBUG=-all

# Wine is needed because the upstream project bundles its custom Luau and
# luau-ast executables as Windows binaries. The wrappers below expose them
# under the Linux names expected by the engine.
RUN sed -i 's/Components: main$/Components: main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git python3 bash wine64 \
    && rm -rf /var/lib/apt/lists/*

# Pin the upstream engine to the v15.2-compatible commit inspected for this app.
RUN mkdir -p /opt/luraph \
    && git -C /opt/luraph init \
    && git -C /opt/luraph remote add origin https://github.com/caomod2077/Deobfuscator-Luraph-V15.git \
    && git -C /opt/luraph fetch --depth 1 origin d941f25ccc8c6d0cd519aeaf00433dbba96c554b \
    && git -C /opt/luraph checkout --detach FETCH_HEAD

RUN cat > /opt/luraph/bin/luau <<'EOF'
#!/bin/bash
set -euo pipefail
export WINEDEBUG=-all
if command -v wine64 >/dev/null 2>&1; then
  WINE_BIN="$(command -v wine64)"
elif command -v wine >/dev/null 2>&1; then
  WINE_BIN="$(command -v wine)"
else
  WINE_BIN="/usr/lib/wine/wine64"
fi
args=()
for arg in "$@"; do
  if [[ "$arg" == /* ]]; then arg="Z:${arg//\//\\}"; fi
  args+=("$arg")
done
exec "$WINE_BIN" /opt/luraph/bin/luau.exe "${args[@]}"
EOF
RUN cat > /opt/luraph/bin/luau-ast <<'EOF'
#!/bin/bash
set -euo pipefail
export WINEDEBUG=-all
if command -v wine64 >/dev/null 2>&1; then
  WINE_BIN="$(command -v wine64)"
elif command -v wine >/dev/null 2>&1; then
  WINE_BIN="$(command -v wine)"
else
  WINE_BIN="/usr/lib/wine/wine64"
fi
args=()
for arg in "$@"; do
  if [[ "$arg" == /* ]]; then arg="Z:${arg//\//\\}"; fi
  args+=("$arg")
done
exec "$WINE_BIN" /opt/luraph/bin/luau-ast.exe "${args[@]}"
EOF
RUN chmod +x /opt/luraph/bin/luau /opt/luraph/bin/luau-ast \
    && printf 'print("luau-runtime-ok")\n' > /tmp/sttar-luau-check.luau \
    && WINEPREFIX=/tmp/sttar-wine-build WINEDEBUG=-all /opt/luraph/bin/luau /tmp/sttar-luau-check.luau > /tmp/sttar-luau-check.out \
    && grep -q 'luau-runtime-ok' /tmp/sttar-luau-check.out \
    && WINEPREFIX=/tmp/sttar-wine-build WINEDEBUG=-all /opt/luraph/bin/luau-ast /tmp/sttar-luau-check.luau > /tmp/sttar-luau-ast-check.json \
    && grep -q '"root"' /tmp/sttar-luau-ast-check.json \
    && rm -rf /tmp/sttar-wine-build /tmp/sttar-luau-check.luau /tmp/sttar-luau-check.out /tmp/sttar-luau-ast-check.json

# Exercise the Node + Python + Wine + Luau pipeline on the upstream 170 KB
# Luraph v15.0 fixture before publishing the image.
RUN WINEPREFIX=/tmp/sttar-engine-smoke WINEDEBUG=-all PYTHON_BIN=python3 \
    node /opt/luraph/deob.js /opt/luraph/sample/5ae248d6527b5c01.lua \
    --timeout 120 --budget 120 --max-runs 12 \
    -o /tmp/sttar-engine-smoke.lua \
    && test -s /tmp/sttar-engine-smoke.lua \
    && rm -f /tmp/sttar-engine-smoke.lua

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./
COPY public ./public

RUN chown -R node:node /app /home/node
USER node

EXPOSE 10000
CMD ["node", "server.js"]
