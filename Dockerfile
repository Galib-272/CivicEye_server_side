# CivicEye API image. Build from civiceye_server_side/: docker build -t civiceye-api .
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npm ci
COPY . .
RUN npm run build
# The migration tool (Prisma CLI) is a development dependency, so it gets its own small folder
# with the schema and migrations instead of joining the app's production packages.
RUN mkdir /migrate && cp -r prisma prisma.config.ts /migrate/ \
  && cd /migrate && echo '{"private":true}' > package.json \
  && npm install --no-audit --no-fund \
       "prisma@$(node -p "require('/app/node_modules/prisma/package.json').version")" \
       "dotenv@$(node -p "require('/app/node_modules/dotenv/package.json').version")"
RUN npm prune --omit=dev

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Prisma's migration engine needs OpenSSL.
RUN apk add --no-cache openssl
RUN addgroup -S civiceye && adduser -S civiceye -G civiceye
COPY --from=build --chown=civiceye:civiceye /app/node_modules ./node_modules
COPY --from=build --chown=civiceye:civiceye /app/dist ./dist
COPY --from=build --chown=civiceye:civiceye /app/prisma ./prisma
COPY --from=build --chown=civiceye:civiceye /app/package.json ./package.json
COPY --from=build --chown=civiceye:civiceye /migrate /migrate
USER civiceye
EXPOSE 4000
# Applies any new database migrations, then starts the API. Hosts without a separate release
# step (such as Render's free plan) get an up-to-date schema on every start.
CMD ["sh", "-c", "cd /migrate && ./node_modules/.bin/prisma migrate deploy && cd /app && exec node dist/main.js"]
