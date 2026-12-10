FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-slim AS runner

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

ARG UID=1000
ARG GID=1000
RUN if [ "${GID}" != "1000" ]; then groupmod -o -g "${GID}" node; fi \
    && if [ "${UID}" != "1000" ]; then usermod -o -u "${UID}" -g "${GID}" node; fi \
    && mkdir -p /app/data \
    && chown -R "${UID}:${GID}" /app

USER node

CMD ["node", "dist/main.js"]
