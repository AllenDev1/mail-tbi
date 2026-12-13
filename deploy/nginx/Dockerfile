# Builds the web app and serves it with Nginx. Build context: repository root.
FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS web
WORKDIR /src
COPY package.json package-lock.json* ./
COPY packages/jmap/package.json packages/jmap/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root=false || npm install --workspace apps/web
COPY packages/jmap packages/jmap
COPY apps/web apps/web
RUN npm run build --workspace apps/web

FROM nginx:1.31.0-alpine@sha256:2f07d83bf561b506400dc183b1b2003803e39efbd22451f848adaba14d28c7c7
COPY deploy/nginx/templates /etc/nginx/templates
COPY deploy/nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY deploy/nginx/autoconfig-proxy.conf /etc/nginx/snippets/autoconfig-proxy.conf
COPY --from=web /src/apps/web/dist /usr/share/nginx/html
