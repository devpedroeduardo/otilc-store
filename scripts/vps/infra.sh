#!/usr/bin/env bash
# Infraestrutura compartilhada das lojas do VPS (spec-043): Caddy e Postgres.
# Uso: scripts/vps/infra.sh <up|down|ps|logs [serviço]|reload>
#   up      cria stores/_infra.env (senha do superusuário do Postgres, chmod 600) na primeira vez e
#           sobe caddy e postgres na rede Docker `lojas`
#   down    para caddy e postgres; os volumes (bancos e certificados) ficam
#   reload  recarrega o Caddyfile e os sites das lojas
set -euo pipefail
# shellcheck source=scripts/vps/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ $# -ge 1 ]] || falha "uso: $0 <up|down|ps|logs [serviço]|reload>"
comando="$1"
shift

case "$comando" in
  up)
    mkdir -p "$LOJAS_STORES_DIR" "$LOJAS_SITES_DIR"
    if [[ ! -f "$INFRA_ENV" ]]; then
      (umask 077 && printf 'POSTGRES_PASSWORD=%s\n' "$(segredo)" >"$INFRA_ENV")
      echo "Criado $INFRA_ENV (chmod 600)."
    fi
    infra_compose up -d --wait
    ;;
  down) infra_compose down ;;
  ps) infra_compose ps ;;
  logs) infra_compose logs -f --tail 200 "$@" ;;
  reload) caddy_reload ;;
  *) falha "comando desconhecido: $comando" ;;
esac
