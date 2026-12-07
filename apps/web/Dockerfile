FROM node:22-alpine AS build
WORKDIR /repo
ARG NEXT_PUBLIC_API_URL=http://localhost:3333
ARG API_URL=http://localhost:3333
# Marca da loja (spec-042), sem valor padrão: a imagem é de uma marca só. Vazia, o build para
# aqui, antes do npm ci. Ex.: docker build --build-arg STORE_BRAND=demo -f apps/web/Dockerfile .
ARG STORE_BRAND
RUN test -n "$STORE_BRAND" || { echo 'Defina --build-arg STORE_BRAND=otilc ou demo.' >&2; exit 1; }
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL API_URL=$API_URL NEXT_TELEMETRY_DISABLED=1 \
  STORE_BRAND=$STORE_BRAND
COPY package.json package-lock.json turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @otilc/web --workspace @otilc/shared --include-workspace-root
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w @otilc/shared && npm run build -w @otilc/web

# O modo standalone do Next.js gera um servidor enxuto, sem a pasta node_modules inteira.
FROM node:22-alpine
# A mesma marca do build vale no servidor: as páginas dinâmicas leem STORE_BRAND em runtime.
ARG STORE_BRAND
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 \
  STORE_BRAND=$STORE_BRAND
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static apps/web/.next/static
COPY --from=build /repo/apps/web/public apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
