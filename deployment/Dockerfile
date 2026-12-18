ARG NODE_IMAGE=public.ecr.aws/docker/library/node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
FROM ${NODE_IMAGE} AS apt-base
RUN mkdir -p /etc/ssl/certs \
    && if [ ! -s /etc/ssl/certs/ca-certificates.crt ]; then node -e "process.stdout.write(require('node:tls').rootCertificates.join('\n')+'\n')" > /etc/ssl/certs/ca-certificates.crt; fi \
    && sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources

FROM apt-base AS build
WORKDIR /opt/roppo
RUN apt-get -o Acquire::Retries=3 update \
    && apt-get -o Acquire::Retries=3 install -y --no-install-recommends make g++ python3 curl \
    && rm -rf /var/lib/apt/lists/*
ENV npm_config_nodedir=/usr/local
COPY package.json package-lock.json ./
COPY bin/prepare-pty.mjs bin/prepare-workspace.mjs ./bin/
COPY web/workspace-ui/package.json web/workspace-ui/package-lock.json ./web/workspace-ui/
COPY bin/latex/ ./bin/latex/
RUN --mount=type=cache,target=/opt/roppo/.local/tectonic npm ci && npm run setup:latex
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/roppo/browser-runtime
RUN node node_modules/playwright-core/cli.js install --no-progress ffmpeg
COPY tsconfig.json ./
COPY src ./src
COPY packages/harness/package.json packages/harness/tsconfig.json ./packages/harness/
COPY packages/harness/LICENSE packages/harness/NOTICE ./packages/harness/
COPY packages/harness/src ./packages/harness/src
COPY bin/build-ssh-workspace.mjs bin/download-node.mjs ./bin/
COPY web ./web
COPY plugins ./plugins
RUN --mount=type=cache,target=/opt/roppo/.local/ssh-node-cache \
    npm run build:harness && npm run build:workspace && npm run build:ssh-workspace && npm prune --omit=dev

FROM apt-base AS runtime
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    apt-get -o Acquire::Retries=3 update \
    && apt-get -o Acquire::Retries=3 install -y --no-install-recommends ca-certificates git openssh-client python3 bubblewrap socat bsdutils procps chromium fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/roppo
COPY --from=build /opt/roppo/package*.json ./
COPY --from=build /opt/roppo/node_modules ./node_modules
COPY --from=build /opt/roppo/src ./src
COPY --from=build /opt/roppo/packages/harness/dist ./packages/harness/dist
COPY --from=build /opt/roppo/plugins ./plugins
COPY --from=build /opt/roppo/dist ./dist
COPY bin/roppo.mjs ./bin/roppo.mjs
COPY bin/latex/build.mjs bin/latex/runtime.mjs ./bin/latex/
COPY --from=build /opt/roppo/browser-runtime ./browser-runtime
RUN chown -R node:node /opt/roppo/browser-runtime
COPY deployment/container-entrypoint.py deployment/MOBY-PROFILES-LICENSE ./deployment/
COPY LICENSE NOTICE THIRD_PARTY.md ./
COPY docs/THIRD_PARTY_CHAT.md docs/THIRD_PARTY_BROWSER.md ./docs/
COPY docs/licenses ./docs/licenses
# Local build contexts may contain owner-only source files. Keep code owned
# by root and readable, but never writable, by the runtime user.
RUN chmod -R go+rX,go-w src plugins bin deployment package*.json \
    && mkdir -p /data && chown node:node /data
USER node:node
ENV NODE_ENV=production NODE_OPTIONS=--conditions=roppo-production HOME=/data/state/home PLAYWRIGHT_BROWSERS_PATH=/opt/roppo/browser-runtime ROPPO_BUNDLED_CHROMIUM=/usr/bin/chromium
RUN node --import tsx src/cli.ts backends list && node bin/roppo.mjs harness --help
EXPOSE 4337
HEALTHCHECK --interval=10s --timeout=4s --start-period=45s --retries=3 CMD ["node", "--import", "tsx", "src/container-cli.ts", "health"]
ENTRYPOINT ["python3", "/opt/roppo/deployment/container-entrypoint.py"]
CMD ["serve"]
