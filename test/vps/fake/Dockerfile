# Stand-ins for the server and the accounts service, to test util/vps/masqpro.
FROM node:24-alpine AS server
WORKDIR /multirole
COPY server.mjs ./
RUN echo '{}' > config.json
CMD ["node", "server.mjs"]

FROM node:24-alpine AS service
WORKDIR /service
COPY service.mjs ./
COPY backup.ts ./src/
CMD ["node", "service.mjs"]

FROM node:24-alpine AS bots
WORKDIR /bots
CMD ["sh", "-c", "echo $(cat /cards/card), $MAX_BOTS bots; exec sleep 1000"]

FROM node:24-alpine AS videos
WORKDIR /videos
CMD ["sh", "-c", "cat /cards/card; exec node -e 'require(`http`).createServer((q, r) => r.end(`videos answer`)).listen(8091)'"]
