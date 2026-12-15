FROM node:22-bookworm-slim
WORKDIR /opt/software-hub
COPY server.mjs openlist.mjs official-downloads.mjs download-limiter.mjs share-aliases.mjs traefik-client.mjs ./
COPY public/ ./public/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 STATE_DIR=/var/lib/software-hub
USER node
EXPOSE 8787
CMD ["node", "server.mjs"]
