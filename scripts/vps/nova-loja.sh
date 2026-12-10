#!/usr/bin/env bash
# Cria uma loja nova no VPS (spec-043): usuário e banco só dela no Postgres das lojas, senha
# aleatória gerada aqui e o arquivo stores/<slug>.env (chmod 600) a partir do stores/example.env.
# Uso: scripts/vps/nova-loja.sh <slug> [CHAVE=valor ...]
#   As CHAVE=valor opcionais pré-preenchem o .env. Só valem chaves sem segredo: STORE_BRAND,
#   LOJA_HOST, LOJA_HOST_API, LOJA_HOSTS_REDIRECT, LOJA_TLS, LOJA_IMAGEM_API, LOJA_IMAGEM_WEB,
#   LOJA_IMAGEM_SEED e LOJA_TAG. Tokens do Pix e chaves de e-mail você preenche no arquivo.
# Recusa uma loja que já existe (arquivo, usuário ou banco). A senha nunca sai na tela, em log,
# em argumento de processo nem no histórico do shell: vai pelo stdin do psql e direto ao arquivo.
set -euo pipefail
# shellcheck source=scripts/vps/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ $# -ge 1 ]] || falha "uso: $0 <slug> [CHAVE=valor ...]"
slug="$1"
shift
valida_slug "$slug"

declare -A extras=()
for par in "$@"; do
  chave="${par%%=*}"
  case "$chave" in
    STORE_BRAND | LOJA_HOST | LOJA_HOST_API | LOJA_HOSTS_REDIRECT | LOJA_TLS | LOJA_IMAGEM_API | \
      LOJA_IMAGEM_WEB | LOJA_IMAGEM_SEED | LOJA_TAG) ;;
    *) falha "chave não aceita aqui: $chave (edite o arquivo da loja depois de criado)." ;;
  esac
  [[ "$par" == *=* ]] || falha "use CHAVE=valor: $par"
  extras["$chave"]="${par#*=}"
done

arquivo="$LOJAS_STORES_DIR/$slug.env"
[[ ! -e "$arquivo" ]] || falha "a loja $slug já existe ($arquivo). Nada foi alterado."
ident="$(db_ident "$slug")"

# Sobra de uma loja apagada à mão também conta como loja existente: nada é sobrescrito.
existe="$(psql_admin -tA <<SQL
SELECT (SELECT count(*) FROM pg_roles WHERE rolname = '$ident')
     + (SELECT count(*) FROM pg_database WHERE datname = '$ident');
SQL
)"
[[ "$existe" == 0 ]] || falha "o usuário ou o banco $ident já existe no Postgres. Nada foi alterado."

senha="$(segredo)"
mkdir -p "$LOJAS_STORES_DIR"
tmp="$(umask 077 && mktemp "$arquivo.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

while IFS= read -r linha || [[ -n "$linha" ]]; do
  chave="${linha%%=*}"
  case "$linha" in
    LOJA_SLUG=*) printf 'LOJA_SLUG=%s\n' "$slug" ;;
    DATABASE_URL=*) printf 'DATABASE_URL=postgres://%s:%s@postgres:5432/%s\n' "$ident" "$senha" "$ident" ;;
    # Sem valor: em produção a API não sobe até você preencher os do Mercado Pago da loja.
    MP_ACCESS_TOKEN=* | MP_WEBHOOK_SECRET=*) printf '%s=\n' "$chave" ;;
    *)
      if [[ "$linha" == *=* && -v "extras[$chave]" ]]; then
        printf '%s=%s\n' "$chave" "${extras[$chave]}"
      else
        printf '%s\n' "$linha"
      fi
      ;;
  esac
done <"$INFRA_DIR/stores/example.env" >"$tmp"

# Erro em comando com senha não vai para o log do Postgres (log_min_error_statement).
psql_admin <<SQL
SET log_min_error_statement TO PANIC;
CREATE ROLE $ident LOGIN PASSWORD '$senha';
SQL
# O REVOKE tira o CONNECT padrão de PUBLIC: só o usuário da loja entra no banco dela. Se o banco
# não sair, o usuário criado acima sai junto, para uma nova tentativa não esbarrar num órfão.
if ! psql_admin <<SQL
CREATE DATABASE $ident OWNER $ident;
REVOKE CONNECT, TEMPORARY ON DATABASE $ident FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE $ident TO $ident;
SQL
then
  if psql_admin <<<"DROP DATABASE IF EXISTS $ident; DROP ROLE IF EXISTS $ident;"; then
    falha "não deu para criar o banco $ident. O usuário criado foi removido e nada ficou para trás."
  fi
  falha "não deu para criar o banco $ident, e a limpeza falhou: remova $ident à mão (DROP DATABASE e DROP ROLE)."
fi

chmod 600 "$tmp"
mv "$tmp" "$arquivo"
trap - EXIT
echo "Loja $slug criada: banco e usuário $ident, arquivo $arquivo (chmod 600)."
echo "Preencha no arquivo os domínios, a tag das imagens e os tokens do Pix, e rode:"
echo "  scripts/vps/loja.sh $slug up"
