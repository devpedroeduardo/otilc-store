# shellcheck shell=bash
# Funções comuns dos scripts do VPS (spec-043). Não rode direto: os outros scripts fazem `source`.
#
# LOJAS_STORES_DIR e LOJAS_SITES_DIR trocam as pastas de segredos e de sites do Caddy. O padrão é
# infra/vps/stores e infra/vps/caddy/sites; a prova local (test-local.sh) usa pastas temporárias.

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INFRA_DIR="$RAIZ/infra/vps"
LOJAS_STORES_DIR="${LOJAS_STORES_DIR:-$INFRA_DIR/stores}"
LOJAS_SITES_DIR="${LOJAS_SITES_DIR:-$INFRA_DIR/caddy/sites}"
INFRA_ENV="$LOJAS_STORES_DIR/_infra.env"

falha() {
  echo "ERRO: $*" >&2
  exit 1
}

# Slug da loja: vira nome de projeto compose, de arquivo e (com _ no lugar de -) de banco e usuário.
valida_slug() {
  [[ "$1" =~ ^[a-z0-9-]+$ ]] || falha "slug inválido \"$1\": use só minúsculas, números e hífen."
  [[ ${#1} -le 40 ]] || falha "slug com mais de 40 caracteres."
}

# Nome do banco e do usuário da loja. O slug não tem _, então a troca de - por _ não colide.
db_ident() {
  echo "loja_${1//-/_}"
}

# Valor de uma chave do .env (a última ocorrência vale, como no compose). Sem `source`: o arquivo
# tem valores com espaço e sinais, que o shell interpretaria.
env_get() {
  local arquivo="$1" chave="$2" linha valor=''
  while IFS= read -r linha || [[ -n "$linha" ]]; do
    [[ "$linha" == "$chave="* ]] && valor="${linha#"$chave="}"
  done <"$arquivo"
  printf '%s' "$valor"
}

# Troca (ou acrescenta) uma chave do .env sem passar o valor por argumento de outro processo, e
# mantém a permissão 600: o arquivo novo nasce com umask 077 e substitui o antigo com mv.
env_set() {
  local arquivo="$1" chave="$2" valor="$3" linha achou=0 tmp
  [[ "$valor" != *$'\n'* ]] || falha "valor de $chave com quebra de linha."
  tmp="$(umask 077 && mktemp "$arquivo.XXXXXX")"
  while IFS= read -r linha || [[ -n "$linha" ]]; do
    if [[ "$linha" == "$chave="* ]]; then
      printf '%s=%s\n' "$chave" "$valor"
      achou=1
    else
      printf '%s\n' "$linha"
    fi
  done <"$arquivo" >"$tmp"
  [[ $achou -eq 1 ]] || printf '%s=%s\n' "$chave" "$valor" >>"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$arquivo"
}

# Roda um comando com o ambiente limpo. O compose dá prioridade às variáveis do shell sobre o
# --env-file: um DATABASE_URL ou STORE_BRAND exportado no terminal trocaria o banco ou a marca da
# loja. Passam só PATH, HOME, as variáveis do Docker e as de interop do WSL; o resto vem do
# stores/<slug>.env ou é passado de propósito como NOME=valor antes do comando.
ambiente_limpo() {
  local passa=("PATH=$PATH" "HOME=${HOME:-/root}" "LOJAS_SITES_DIR=$LOJAS_SITES_DIR") v
  for v in DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY \
    XDG_RUNTIME_DIR WSL_INTEROP WSL_DISTRO_NAME WSLENV; do
    if [[ -n "${!v:-}" ]]; then passa+=("$v=${!v}"); fi
  done
  env -i "${passa[@]}" "$@"
}

infra_compose() {
  [[ -f "$INFRA_ENV" ]] || falha "falta $INFRA_ENV: rode scripts/vps/infra.sh up primeiro."
  ambiente_limpo docker compose -f "$INFRA_DIR/infra.compose.yml" --env-file "$INFRA_ENV" "$@"
}

# psql como superusuário, pelo socket do container (sem senha e sem rede). SQL entra pelo stdin.
psql_admin() {
  infra_compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"
}

# Segredo aleatório em hexadecimal (64 caracteres): cabe em URL sem escapar nada.
segredo() {
  head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n'
}

caddy_reload() {
  infra_compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
}
