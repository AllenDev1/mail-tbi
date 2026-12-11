# Builds the web app and serves it with Nginx. Build context: repository root.
FROM node:22-alpine AS web
WORKDIR /src
COPY package.json package-lock.json* ./
COPY packages/jmap/package.json packages/jmap/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root=false || npm install --workspace apps/web
COPY packages/jmap packages/jmap
COPY apps/web apps/web
RUN npm run build --workspace apps/web

FROM nginx:1.29-alpine
COPY deploy/nginx/templates /etc/nginx/templates
COPY deploy/nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY deploy/nginx/autoconfig-proxy.conf /etc/nginx/snippets/autoconfig-proxy.conf
COPY --from=web /src/apps/web/dist /usr/share/nginx/html
