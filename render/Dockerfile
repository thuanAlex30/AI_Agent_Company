# Build context is the repository root. UI is either frontend or storefront.
FROM node:20-alpine AS build
ARG UI
WORKDIR /app
RUN test "$UI" = frontend || test "$UI" = storefront
COPY ${UI}/package*.json ./
RUN npm ci --include=dev
COPY ${UI}/ ./
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY --from=build /app/nginx.conf /etc/nginx/bizops.conf
COPY render/proxy.sh /docker-entrypoint.d/40-bizops.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/40-bizops.sh /etc/nginx/bizops.conf && chmod 755 /docker-entrypoint.d/40-bizops.sh
EXPOSE 10000
