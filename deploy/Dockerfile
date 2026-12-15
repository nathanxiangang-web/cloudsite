FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
WORKDIR /opt/software-hub
COPY server.mjs openlist.mjs official-downloads.mjs download-limiter.mjs share-aliases.mjs traefik-client.mjs ./
COPY public/ ./public/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 STATE_DIR=/var/lib/software-hub
USER node
EXPOSE 8787
CMD ["node", "server.mjs"]
