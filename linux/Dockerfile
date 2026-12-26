FROM node:24-bookworm-slim AS build
WORKDIR /opt/privateserve
COPY . .
RUN mv linux/debian /packaging && PS_IMAGE_BUILD=1 node linux/prepare.mjs && node --check server.mjs && node --check linux/linux.js
RUN mkdir /desktop && mv linux/desktop/* cc-switch.cjs CC-Switch-LICENSE.txt quwork-*.cjs quwork-authorization.html tray.png /desktop/

FROM build AS native
COPY --from=psassets /bohr.tgz /tmp/bohr.tgz
RUN tar -xzf /tmp/bohr.tgz --strip-components=2 package/bin/bohr && chmod 0755 bohr && ./bohr --version

FROM native AS package
RUN sh /packaging/build.sh

FROM scratch AS deb
COPY --from=package /out/ /

FROM native AS gui-package
COPY --from=psassets /electron/ /electron/
COPY --from=psassets /cc-panel /tmp/cc-panel
COPY --from=psassets /magpie/ node_modules/magpie-krowork/
RUN sh /desktop/build.sh

FROM scratch AS desktop
COPY --from=gui-package /out/ /

FROM node:24-bookworm-slim AS runtime
WORKDIR /opt/privateserve
COPY --from=build /opt/privateserve/ ./
ENV HOME=/data NODE_ENV=production PS_CONTAINER=1
RUN mkdir /data /secrets && chown node:node /data /secrets && chmod 700 /data /secrets
USER node
EXPOSE 8780 8781
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8780/healthz').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","linux/serve.mjs"]
