# Builds the web app and serves it with Nginx. Build context: repository root.
FROM node:22.24.0-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS web
WORKDIR /src
COPY package.json package-lock.json* ./
COPY packages/jmap/package.json packages/jmap/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root=false || npm install --workspace apps/web
COPY packages/jmap packages/jmap
COPY apps/web apps/web
RUN npm run build --workspace apps/web

FROM nginx:1.30.9-alpine@sha256:f4d899d80aace5e118306956588eb256be0a1bcac97058d98e4788cd1c9082d5
COPY deploy/nginx/templates /etc/nginx/templates
COPY deploy/nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY deploy/nginx/autoconfig-proxy.conf /etc/nginx/snippets/autoconfig-proxy.conf
COPY --from=web /src/apps/web/dist /usr/share/nginx/html
