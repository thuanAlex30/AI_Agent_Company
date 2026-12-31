# Render Docker web service, repository root as build context.
FROM node:20-alpine AS storefront
WORKDIR /shop
COPY storefront/package.json storefront/package-lock.json ./
RUN npm ci --include=dev
COPY storefront/index.html storefront/vite.config.js ./
COPY storefront/src ./src
COPY storefront/public ./public
RUN npm run build

FROM node:20-alpine AS runtime
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && mkdir /app/logs && chown node:node /app/logs
COPY backend/src ./src
COPY backend/docs/contract ./docs/contract
COPY --from=storefront /shop/dist ./dist
ENV NODE_ENV=production PORT=10000
USER node
EXPOSE 10000
CMD ["node","src/cafe.js"]
