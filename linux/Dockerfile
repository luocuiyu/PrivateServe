FROM node:24-bookworm-slim AS build
WORKDIR /opt/privateserve
COPY . .
RUN mv linux/debian /packaging && PS_IMAGE_BUILD=1 node linux/prepare.mjs && node --check server.mjs

FROM build AS package
RUN sh /packaging/build.sh

FROM scratch AS deb
COPY --from=package /out/ /

FROM node:24-bookworm-slim AS runtime
WORKDIR /opt/privateserve
COPY --from=build /opt/privateserve/ ./
ENV HOME=/data NODE_ENV=production PS_CONTAINER=1
RUN mkdir /data /secrets && chown node:node /data /secrets && chmod 700 /data /secrets
USER node
EXPOSE 8780 8781
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8780/healthz').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","linux/serve.mjs"]
