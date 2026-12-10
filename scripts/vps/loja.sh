#!/usr/bin/env bash
# Opera uma loja do VPS (spec-043) sem tocar nas outras. Lê tudo de stores/<slug>.env.
# Uso: scripts/vps/loja.sh <slug> <comando>
#   up             migra o banco, sobe api e web na tag do .env e publica o site no Caddy
#   update <tag>   baixa as imagens da tag, migra e só então troca api e web; se a migração
#                  falhar, para com erro e a loja segue na versão anterior
#   migrate        só aplica as migrações da tag do .env
#   seed           catálogo da Loja Demo (APAGA catálogo e pedidos); no VPS, só na demo
#   admin          cria um admin do painel (interativo, a senha é digitada sem eco)
#   logs [serviço] acompanha os logs (api, web)
#   ps             estado dos containers da loja
#   down           para a loja e tira o site do Caddy; o banco fica
# A migração roda antes da api nova subir: ela precisa ser compatível com a versão anterior da
# API (expand/contract, ver docs/deploy-vps.md).
set -euo pipefail
# shellcheck source=scripts/vps/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ $# -ge 2 ]] || falha "uso: $0 <slug> <up|update <tag>|migrate|seed|admin|logs [serviço]|ps|down>"
slug="$1"
comando="$2"
shift 2
valida_slug "$slug"

arquivo="$LOJAS_STORES_DIR/$slug.env"
[[ -f "$arquivo" ]] || falha "loja $slug não existe ($arquivo). Crie com scripts/vps/nova-loja.sh."
[[ "$(stat -c %a "$arquivo")" == 600 ]] || falha "$arquivo precisa de chmod 600 (tem segredos)."
[[ "$(env_get "$arquivo" LOJA_SLUG)" == "$slug" ]] || falha "LOJA_SLUG de $arquivo não é $slug."

# docker compose do projeto loja-<slug>. NOME=valor antes dos argumentos troca uma variável do
# .env só nesta chamada (ex.: LOJA_TAG no update).
loja_compose() {
  local definidas=()
  while [[ $# -gt 0 && "$1" == [A-Z_]*=* ]]; do
    definidas+=("$1")
    shift
  done
  ambiente_limpo "${definidas[@]}" docker compose -f "$INFRA_DIR/loja.compose.yml" \
    --env-file "$arquivo" "$@"
}

valida_host() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || falha "domínio inválido em $arquivo: \"$1\"."
}

# Gera sites/<slug>.caddy a partir do .env. Os domínios passam pela validação acima antes de
# entrar no Caddyfile, para um valor torto não injetar configuração.
publica_site() {
  local host host_api redirects tls linha_tls='' destino tmp r lista=()
  host="$(env_get "$arquivo" LOJA_HOST)"
  host_api="$(env_get "$arquivo" LOJA_HOST_API)"
  redirects="$(env_get "$arquivo" LOJA_HOSTS_REDIRECT)"
  tls="$(env_get "$arquivo" LOJA_TLS)"
  valida_host "$host"
  valida_host "$host_api"
  case "$tls" in
    '') ;;
    internal) linha_tls=$'\ttls internal\n' ;;
    *) falha "LOJA_TLS aceita só vazio (Let's Encrypt) ou internal (prova local)." ;;
  esac
  mkdir -p "$LOJAS_SITES_DIR"
  destino="$LOJAS_SITES_DIR/$slug.caddy"
  tmp="$(mktemp "$destino.XXXXXX")"
  {
    printf '# Loja %s: gerado pelo scripts/vps/loja.sh a partir de stores/%s.env.\n' "$slug" "$slug"
    printf '%s {\n%s\tencode zstd gzip\n\treverse_proxy loja-%s-web:3000\n}\n' \
      "$host" "$linha_tls" "$slug"
    printf '%s {\n%s\treverse_proxy loja-%s-api:3333\n}\n' "$host_api" "$linha_tls" "$slug"
    read -r -a lista <<<"$redirects"
    for r in "${lista[@]}"; do
      valida_host "$r"
      printf '%s {\n%s\tredir https://%s{uri} permanent\n}\n' "$r" "$linha_tls" "$host"
    done
  } >"$tmp"
  chmod 644 "$tmp"
  mv "$tmp" "$destino"
  caddy_reload
}

migra() {
  loja_compose "$@" --profile ferramentas run --rm migrate
}

case "$comando" in
  up)
    migra
    loja_compose up -d --wait api web
    publica_site
    echo "Loja $slug no ar na tag $(env_get "$arquivo" LOJA_TAG)."
    ;;

  update)
    [[ $# -eq 1 ]] || falha "uso: $0 $slug update <tag>"
    tag="$1"
    [[ "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || falha "tag inválida: $tag"
    anterior="$(env_get "$arquivo" LOJA_TAG)"
    # LOJAS_SEM_PULL=1 só na prova local, em que as imagens são buildadas na máquina.
    if [[ "${LOJAS_SEM_PULL:-}" != 1 ]]; then
      loja_compose "LOJA_TAG=$tag" --profile ferramentas pull migrate api web
    fi
    # Gancho da spec-044: o backup do banco desta loja entra aqui, antes da migração.
    if ! migra "LOJA_TAG=$tag"; then
      falha "a migração da tag $tag falhou. Nada foi trocado: a loja $slug segue na tag $anterior."
    fi
    if ! loja_compose "LOJA_TAG=$tag" up -d --wait api web; then
      falha "api ou web da tag $tag não ficaram saudáveis. Volte com: $0 $slug update $anterior"
    fi
    env_set "$arquivo" LOJA_TAG_ANTERIOR "$anterior"
    env_set "$arquivo" LOJA_TAG "$tag"
    echo "Loja $slug atualizada: $anterior -> $tag."
    ;;

  migrate) migra ;;

  seed)
    [[ "$(env_get "$arquivo" STORE_BRAND)" == demo ]] ||
      falha "no VPS a seed só roda na Loja Demo (STORE_BRAND=demo): ela apaga catálogo e pedidos."
    url="$(env_get "$arquivo" DATABASE_URL)"
    usuario="${url#*://}"
    usuario="${usuario%%:*}"
    alvo_esperado="$usuario@postgres"
    # O guard da seed pede o alvo escrito por quem opera. Sem terminal (automação, prova local),
    # ele vem de SEED_REMOTE_TARGET no ambiente de quem chamou.
    if [[ -t 0 ]]; then
      echo "A seed APAGA o catálogo e os pedidos da loja $slug."
      read -r -p "Digite $alvo_esperado para confirmar: " alvo
    else
      alvo="${SEED_REMOTE_TARGET:-}"
    fi
    loja_compose "SEED_REMOTE_TARGET=$alvo" --profile ferramentas run --rm seed
    ;;

  admin) loja_compose run --rm api node dist/scripts/create-admin.js ;;
  logs) loja_compose logs -f --tail 200 "$@" ;;
  ps) loja_compose ps ;;

  down)
    loja_compose down
    rm -f "$LOJAS_SITES_DIR/$slug.caddy"
    caddy_reload
    ;;

  *) falha "comando desconhecido: $comando" ;;
esac
