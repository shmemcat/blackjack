FROM node:22-alpine AS build
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci --prefer-offline --no-audit --no-fund
COPY web ./web
ENV VITE_BASE_PATH=/blackjack/ \
    VITE_ACCOUNT_API_URL=/api/account \
    VITE_CARDS_HOME_URL=https://cards.shmem.dev/
RUN npm --prefix web run build

FROM nginx:alpine
ENV CARDS_DNS_RESOLVER=127.0.0.11
COPY web/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/web/dist /usr/share/nginx/html/blackjack
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -q --spider http://127.0.0.1/blackjack/ || exit 1
