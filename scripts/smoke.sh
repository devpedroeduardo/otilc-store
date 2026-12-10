#!/bin/sh
# Smoke test de leitura da loja em produção (ou local).
# Uso: scripts/smoke.sh <URL_DA_API> <URL_DA_LOJA>
#   ex.: scripts/smoke.sh http://localhost:3333 http://localhost:3000
# Loja Demo (spec-042): BRAND=demo scripts/smoke.sh <URL_DA_API> <URL_DA_LOJA>
#   Além do de sempre, falha se "OTILC" (em qualquer caixa) ou "Veja além" aparecer no corpo,
#   no <title> ou nos headers de qualquer resposta.
# Com CA própria (spec-043), ex.: a CA interna do Caddy na prova do VPS:
#   SMOKE_CA_CERT=/caminho/root.crt scripts/smoke.sh https://api.otilc.localhost https://otilc.localhost
# Só faz GET: não cria pedido, não faz login, não envia segredo.
# Sai com código diferente de zero na primeira falha.
set -eu

if [ $# -ne 2 ]; then
  echo "Uso: [BRAND=otilc|demo] $0 <URL_DA_API> <URL_DA_LOJA>" >&2
  exit 2
fi

brand="${BRAND:-otilc}"
case "$brand" in
  otilc | demo) ;;
  *)
    echo "BRAND precisa ser otilc ou demo." >&2
    exit 2
    ;;
esac

if [ -n "${SMOKE_CA_CERT:-}" ] && [ ! -r "$SMOKE_CA_CERT" ]; then
  echo "SMOKE_CA_CERT não é um arquivo legível: $SMOKE_CA_CERT" >&2
  exit 2
fi

api="${1%/}"
web="${2%/}"
tmp="$(mktemp)"
headers="$(mktemp)"
trap 'rm -f "$tmp" "$headers"' EXIT

# Na Loja Demo, nada da OTILC na resposta: nem no corpo (o <title> está nele), nem nos headers.
# Mostra o trecho achado, para quem lê o log saber onde a marca vazou.
assert_no_otilc() {
  label="$1"
  for part in headers corpo; do
    if [ "$part" = headers ]; then file="$headers"; else file="$tmp"; fi
    hit="$(grep -oiE '.{0,40}(otilc|veja além).{0,40}' "$file" | head -n 1 || true)"
    if [ -n "$hit" ]; then
      echo "FALHOU  $label: a OTILC aparece em $part da Loja Demo: $hit" >&2
      exit 1
    fi
  done
}

# get <rótulo> <url> [segundos]: guarda corpo em $tmp e headers em $headers e exige HTTP 200.
get() {
  label="$1"
  url="$2"
  max_time="${3:-30}"
  status="$(curl -sS ${SMOKE_CA_CERT:+--cacert "$SMOKE_CA_CERT"} -D "$headers" -o "$tmp" -w '%{http_code}' --connect-timeout 10 --max-time "$max_time" "$url" || true)"
  if [ "$status" != "200" ]; then
    echo "FALHOU  $label ($url): HTTP ${status:-000}" >&2
    exit 1
  fi
  if [ "$brand" = demo ]; then
    assert_no_otilc "$label"
    title="$(tr '\n' ' ' <"$tmp" | grep -o '<title>[^<]*</title>' | head -n 1 || true)"
    echo "OK      $label${title:+ $title}"
  else
    echo "OK      $label"
  fi
}

# O primeiro acesso pode acordar o Render free (cerca de 1 min): mais tempo só para ele.
get "API /api/health" "$api/api/health" 120

get "API lista pública de produtos" "$api/api/products"
slug="$(grep -o '"slug":"[^"]*"' "$tmp" | head -n 1 | cut -d '"' -f 4)"
if [ -z "$slug" ]; then
  echo "FALHOU  a listagem pública não trouxe nenhum produto" >&2
  exit 1
fi

get "Loja: home" "$web/"
get "Loja: página de produto ($slug)" "$web/produto/$slug"

get "Loja: login do admin" "$web/admin/login"
if ! grep -q 'Entrar' "$tmp"; then
  echo "FALHOU  a tela de login do admin não mostrou o formulário" >&2
  exit 1
fi

echo "Smoke test concluído ($brand): tudo certo."
