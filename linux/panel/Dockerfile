# syntax=docker/dockerfile:1
# The Windows and Linux panels share one pinned upstream revision and frontend.
FROM node:24-bookworm AS frontend
WORKDIR /build
RUN git init cc && git -C cc remote add origin https://github.com/farion1231/cc-switch.git && \
    git -C cc fetch --depth=1 origin 9b6e62e8c4303783a14e6961db6cb5cda53471d7 && \
    git -C cc switch --detach FETCH_HEAD
RUN npm install --global pnpm@10.12.3 && cd cc && pnpm install --frozen-lockfile
COPY embedded/prepare.cjs embedded/panel.rs embedded/use-host-theme.ts embedded/
COPY linux/panel/prepare.cjs linux/panel/panel.rs linux/panel/
RUN node embedded/prepare.cjs cc && node linux/panel/prepare.cjs cc && cd cc && pnpm run build:renderer

FROM rust:1.95.0-slim-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config lld libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev \
    librsvg2-dev libxdo-dev libx11-dev
ENV CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_OPT_LEVEL=1 \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS=64 CARGO_BUILD_JOBS=6 RUSTFLAGS=-Clink-arg=-fuse-ld=lld
WORKDIR /build/src-tauri
COPY --from=frontend /build/cc/src/config ../src/config
COPY --from=frontend /build/cc/dist ../dist
COPY --from=frontend /build/cc/package.json ../
COPY --from=frontend /build/cc/src-tauri ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/src-tauri/target \
    cargo build --release --locked --features tauri/custom-protocol && cp target/release/cc-switch /cc-panel

FROM scratch
COPY --from=build /cc-panel /
