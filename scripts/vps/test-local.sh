#!/usr/bin/env bash
# Prova local da spec-043: duas lojas (otilc e demo) no mesmo host Docker, atrás do Caddy com
# `tls internal`, cada uma com o seu banco. Builda as imagens na máquina, sobe tudo pelos scripts
# de produção (infra.sh, nova-loja.sh e loja.sh) e confere, saindo com erro na primeira falha:
#   - smoke.sh por HTTPS em cada loja, com a demo em modo demo
#   - o usuário do banco de uma loja não conecta no banco da outra
#   - só o Caddy publica portas (80/443)
#   - todo container tem limite de memória e rotação de log
#   - update com migração da demo enquanto a otilc responde /api/health a cada segundo, sem falha
#   - migração quebrada: o update sai com erro e a api da demo nem reinicia
#   - loja vinda do Supabase: pg_dump | pg_restore da seção 12 do docs/deploy-vps.md
# Roda no job `vps` do CI. Precisa de Docker com Compose, curl e as portas 80 e 443 livres.
# Usa pastas temporárias para segredos e sites e apaga tudo no fim (PROVA_MANTER=1 mantém).
# Recusa rodar onde a rede Docker `lojas` já existe, como no VPS de produção.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

prova_tmp="$(mktemp -d)"
chmod 700 "$prova_tmp"
export LOJAS_STORES_DIR="$prova_tmp/stores" LOJAS_SITES_DIR="$prova_tmp/sites"
# shellcheck source=scripts/vps/lib.sh
source scripts/vps/lib.sh

passo() { printf '\n==> %s\n' "$*"; }
ok() { printf 'OK      %s\n' "$*"; }

if docker network inspect lojas >/dev/null 2>&1; then
  rm -rf "$prova_tmp"
  falha "a rede Docker lojas já existe: a prova não roda num host com lojas de verdade."
fi

vigia=''
limpa() {
  local status=$?
  if [[ -n "$vigia" ]]; then kill "$vigia" 2>/dev/null || true; fi
  if [[ "${PROVA_MANTER:-}" == 1 ]]; then
    echo "PROVA_MANTER=1: tudo segue no ar. Segredos e sites em $prova_tmp."
    return
  fi
  if [[ $status -ne 0 ]]; then
    for p in loja-otilc loja-demo lojas; do
      docker compose -p "$p" logs --tail 80 2>/dev/null || true
    done
  fi
  for loja in otilc demo; do
    if [[ -f "$LOJAS_STORES_DIR/$loja.env" ]]; then
      ambiente_limpo docker compose -f "$INFRA_DIR/loja.compose.yml" \
        --env-file "$LOJAS_STORES_DIR/$loja.env" --profile ferramentas down -v --remove-orphans \
        >/dev/null 2>&1 || true
    fi
  done
  if [[ -f "$INFRA_ENV" ]]; then infra_compose down -v >/dev/null 2>&1 || true; fi
  docker rm -f otilc-prova-origem >/dev/null 2>&1 || true
  docker network rm otilc-prova-origem >/dev/null 2>&1 || true
  rm -rf "$prova_tmp"
}
trap limpa EXIT

TAG=prova
TAG_NOVA=prova-2
TAG_QUEBRADA=prova-quebrada

# Imagem da API com uma migração a mais no fim do journal do Drizzle. Só na prova, num
# Dockerfile lido do stdin, sem contexto: os Dockerfiles do repositório não mudam.
api_com_migracao() {
  local base="$1" destino="$2" nome="$3" sql="$4"
  docker build -q -t "otilc-api:$destino" - >/dev/null <<DOCKERFILE
FROM otilc-api:$base
USER root
RUN node -e "const fs = require('fs'); const f = 'drizzle/meta/_journal.json'; \
const j = JSON.parse(fs.readFileSync(f, 'utf8')); \
j.entries.push({ idx: j.entries.length, version: '7', when: Date.now(), tag: '$nome', breakpoints: true }); \
fs.writeFileSync(f, JSON.stringify(j, null, 2));" \
 && printf '%s' '$sql' > drizzle/$nome.sql
USER node
DOCKERFILE
}

passo "Build das imagens (API, loja de cada marca e seed)"
docker build -q -f apps/api/Dockerfile -t "otilc-api:$TAG" . >/dev/null
for loja in otilc demo; do
  docker build -q -f apps/web/Dockerfile -t "otilc-web-$loja:$TAG" \
    --build-arg "STORE_BRAND=$loja" \
    --build-arg "NEXT_PUBLIC_API_URL=https://api.$loja.localhost" \
    --build-arg "API_URL=http://loja-$loja-api:3333" . >/dev/null
done
# A imagem da seed sai do serviço `seed` do docker-compose.yml de desenvolvimento, sem mudá-lo.
ambiente_limpo docker compose -p otilc-prova-seed -f docker-compose.yml --profile seed build -q seed
docker tag otilc-prova-seed-seed "otilc-seed:$TAG"
# Tags da atualização: uma migração que só acrescenta (expand) e outra que quebra no meio.
api_com_migracao "$TAG" "$TAG_NOVA" 0100_prova_expand \
  'CREATE TABLE "prova_expand" ("id" integer);'
# Duas instruções na mesma migração: a primeira passa e a segunda quebra. O Drizzle aplica tudo
# numa transação, então nem a tabela pode sobrar.
api_com_migracao "$TAG_NOVA" "$TAG_QUEBRADA" 0101_prova_quebrada \
  'CREATE TABLE "prova_quebrada" ("id" integer);--> statement-breakpoint SELECT 1 / 0;'
for t in "$TAG_NOVA" "$TAG_QUEBRADA"; do
  for img in otilc-web-otilc otilc-web-demo otilc-seed; do docker tag "$img:$TAG" "$img:$t"; done
done
ok "imagens prontas"

passo "Infraestrutura (Caddy e Postgres)"
scripts/vps/infra.sh up
[[ "$(stat -c %a "$INFRA_ENV")" == 600 ]] || falha "$INFRA_ENV sem chmod 600"
ok "infra no ar, $INFRA_ENV com 600"

passo "Lojas otilc e demo (nova-loja.sh)"
for loja in otilc demo; do
  scripts/vps/nova-loja.sh "$loja" "STORE_BRAND=$loja" "LOJA_HOST=$loja.localhost" \
    "LOJA_HOST_API=api.$loja.localhost" LOJA_HOSTS_REDIRECT= LOJA_TLS=internal \
    LOJA_IMAGEM_API=otilc-api "LOJA_IMAGEM_WEB=otilc-web-$loja" LOJA_IMAGEM_SEED=otilc-seed \
    "LOJA_TAG=$TAG"
  arquivo="$LOJAS_STORES_DIR/$loja.env"
  [[ "$(stat -c %a "$arquivo")" == 600 ]] || falha "$arquivo sem chmod 600"
  # Pix fictício, gerado na hora: em produção a API não sobe sem as duas variáveis.
  env_set "$arquivo" MP_ACCESS_TOKEN "teste-$(segredo)"
  env_set "$arquivo" MP_WEBHOOK_SECRET "teste-$(segredo)"
done
ok "stores/otilc.env e stores/demo.env com 600"

antes="$(sha256sum "$LOJAS_STORES_DIR/otilc.env")"
if scripts/vps/nova-loja.sh otilc >/dev/null 2>&1; then falha "nova-loja.sh sobrescreveu a otilc"; fi
[[ "$(sha256sum "$LOJAS_STORES_DIR/otilc.env")" == "$antes" ]] || falha "otilc.env mudou"
for ruim in Loja-X loja_x 'loja x' ''; do
  if scripts/vps/nova-loja.sh "$ruim" >/dev/null 2>&1; then falha "slug \"$ruim\" passou"; fi
done
ok "nova-loja.sh recusa loja existente e slug inválido"

# CREATE DATABASE falha se outra sessão estiver no template1. O nova-loja.sh tem de sair com erro
# sem deixar usuário, banco nem arquivo para trás.
infra_compose exec -T postgres psql -X -U postgres -d template1 -c 'SELECT pg_sleep(30)' \
  >/dev/null 2>&1 &
segura=$!
for _ in $(seq 1 20); do
  [[ "$(psql_admin -tAc "SELECT count(*) FROM pg_stat_activity WHERE datname = 'template1'")" -gt 0 ]] &&
    break
  sleep 0.5
done
if scripts/vps/nova-loja.sh falha-banco; then falha "nova-loja.sh passou com o template1 ocupado"; fi
psql_admin -tAc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'template1'" \
  >/dev/null
wait "$segura" || true
[[ "$(psql_admin -tAc "SELECT count(*) FROM pg_roles WHERE rolname = 'loja_falha_banco'")
$(psql_admin -tAc "SELECT count(*) FROM pg_database WHERE datname = 'loja_falha_banco'")" == $'0\n0' ]] ||
  falha "o nova-loja.sh deixou usuário ou banco órfão"
[[ ! -e "$LOJAS_STORES_DIR/falha-banco.env" ]] || falha "o nova-loja.sh deixou o .env"
ok "nova-loja.sh com CREATE DATABASE falhando não deixa usuário, banco nem arquivo"

passo "Subindo as lojas (loja.sh up)"
scripts/vps/loja.sh otilc up
scripts/vps/loja.sh demo up

passo "Catálogo"
# Demo: o caminho de produção. O guard da seed aceita o banco remoto só com STORE_BRAND=demo, o
# alvo usuário@host e DATABASE_SSL=disable.
SEED_REMOTE_TARGET=loja_demo@postgres scripts/vps/loja.sh demo seed </dev/null
# OTILC: no VPS a seed dela é recusada (pelo loja.sh e pelo guard). Os dois testes esperam a falha.
if SEED_REMOTE_TARGET=loja_otilc@postgres scripts/vps/loja.sh otilc seed </dev/null; then
  falha "loja.sh seed rodou na otilc"
fi
otilc_url="$(env_get "$LOJAS_STORES_DIR/otilc.env" DATABASE_URL)"
if DATABASE_URL="$otilc_url" docker run --rm --network lojas -e DATABASE_URL -e STORE_BRAND=otilc \
  -e SEED_REMOTE_TARGET=loja_otilc@postgres -e DATABASE_SSL=disable "otilc-seed:$TAG"; then
  falha "o guard da seed deixou a OTILC rodar no Postgres das lojas"
fi
ok "seed da OTILC recusada no Postgres das lojas"
# Só para a prova ter catálogo na otilc: o nome `db` aponta para o Postgres das lojas apenas
# dentro deste container (--add-host), e o guard trata `db` como banco local, que é o caso aqui.
# No VPS isso não existe: nem os compose de infra/vps nem o loja.sh criam o nome `db`.
pg_ip="$(docker inspect -f '{{(index .NetworkSettings.Networks "lojas").IPAddress}}' \
  "$(infra_compose ps -q postgres)")"
DATABASE_URL="${otilc_url/@postgres:/@db:}" docker run --rm --network lojas --add-host "db:$pg_ip" \
  -e DATABASE_URL -e STORE_BRAND=otilc "otilc-seed:$TAG"
ok "catálogos carregados"

passo "CA interna do Caddy"
ca="$prova_tmp/caddy-root.crt"
for _ in $(seq 1 30); do
  infra_compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$ca" >/dev/null 2>&1 && break
  sleep 1
done
[[ -s "$ca" ]] || falha "a CA interna do Caddy não apareceu"
ok "CA copiada"

passo "Smoke por HTTPS"
SMOKE_CA_CERT="$ca" scripts/smoke.sh https://api.otilc.localhost https://otilc.localhost
SMOKE_CA_CERT="$ca" BRAND=demo scripts/smoke.sh https://api.demo.localhost https://demo.localhost

passo "Isolamento dos bancos"
# conecta <loja> <banco>: entra como a api da loja entraria, de outro container na rede `lojas`,
# por TCP e com a senha da loja. A senha vai no ambiente: o -e só com o nome não põe o valor na
# linha de comando.
conecta() {
  local url
  url="$(env_get "$LOJAS_STORES_DIR/$1.env" DATABASE_URL)"
  url="${url#*://*:}"
  PGPASSWORD="${url%%@*}" docker run --rm --network lojas -e PGPASSWORD postgres:17-alpine \
    psql -X -h postgres -U "loja_$1" -d "$2" -tAc 'SELECT 1' 2>&1
}
for par in otilc:demo demo:otilc; do
  dono="${par%%:*}"
  outra="${par##*:}"
  [[ "$(conecta "$dono" "loja_$dono")" == 1 ]] || falha "loja_$dono não entra no próprio banco"
  for banco in "loja_$outra" postgres; do
    if saida="$(conecta "$dono" "$banco")"; then
      falha "loja_$dono conectou em $banco"
    fi
    [[ "$saida" == *"permission denied for database"* ]] || falha "erro inesperado: $saida"
  done
done
ok "cada usuário só entra no banco da própria loja (o resto dá permission denied)"

passo "Portas publicadas"
publicadas="$(for projeto in lojas loja-otilc loja-demo; do
  docker ps --filter "label=com.docker.compose.project=$projeto" --format '{{.Names}} {{.Ports}}'
done | grep -e '->' || true)"
echo "$publicadas"
while read -r nome portas; do
  [[ "$nome" == lojas-caddy-* ]] || falha "$nome publica porta: $portas"
done <<<"$publicadas"
[[ -n "$publicadas" ]] || falha "o Caddy não publicou portas"
caddy_portas="$(docker ps --filter 'label=com.docker.compose.service=caddy' \
  --filter 'label=com.docker.compose.project=lojas' --format '{{.Ports}}' | tr ',' '\n' |
  sed -n 's/.*->\([0-9]*\)\/.*/\1/p' | sort -u | tr '\n' ' ')"
[[ "$caddy_portas" == "443 80 " ]] || falha "o Caddy publica outras portas: $caddy_portas"
ok "só o Caddy publica portas, e só 80 e 443"

passo "Limite de memória e rotação de log"
for projeto in lojas loja-otilc loja-demo; do
  for id in $(docker ps -q --filter "label=com.docker.compose.project=$projeto"); do
    read -r nome mem cpu driver tamanho < <(docker inspect -f \
      '{{.Name}} {{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config "max-size"}}' \
      "$id")
    [[ "$mem" -gt 0 && "$cpu" -gt 0 ]] || falha "$nome sem limite de memória ou CPU"
    [[ "$driver" == json-file && -n "$tamanho" ]] || falha "$nome sem rotação de log"
    echo "        $nome memória=$((mem / 1024 / 1024))M cpu=$((cpu / 10000000))% log=$driver/$tamanho"
  done
done
ok "todo container com limite e rotação de log"

# Consulta o /api/health da otilc a cada segundo até o arquivo de parada aparecer. Conta
# consultas e falhas no arquivo de resultado.
vigia_otilc() {
  local total=0 falhas=0
  while [[ ! -f "$prova_tmp/parar" ]]; do
    total=$((total + 1))
    if ! curl -fsS --cacert "$ca" --max-time 3 -o /dev/null https://api.otilc.localhost/api/health; then
      falhas=$((falhas + 1))
    fi
    sleep 1
  done
  echo "$total $falhas" >"$prova_tmp/vigia"
}

passo "Update da demo com migração, com a otilc sob vigia"
vigia_otilc &
vigia=$!
LOJAS_SEM_PULL=1 scripts/vps/loja.sh demo update "$TAG_NOVA"
sleep 3
touch "$prova_tmp/parar"
wait "$vigia"
read -r total falhas <"$prova_tmp/vigia"
echo "        /api/health da otilc: $total consultas, $falhas falhas"
[[ "$falhas" -eq 0 ]] || falha "a otilc falhou $falhas vezes durante o update da demo"
[[ "$total" -ge 5 ]] || falha "a vigia fez só $total consultas"
[[ "$(env_get "$LOJAS_STORES_DIR/demo.env" LOJA_TAG)" == "$TAG_NOVA" ]] || falha "LOJA_TAG não mudou"
[[ "$(env_get "$LOJAS_STORES_DIR/demo.env" LOJA_TAG_ANTERIOR)" == "$TAG" ]] ||
  falha "LOJA_TAG_ANTERIOR não guardou a tag anterior"
[[ "$(psql_admin -d loja_demo -tAc "SELECT to_regclass('public.prova_expand') IS NOT NULL")" == t ]] ||
  falha "a migração nova não chegou ao banco da demo"
[[ "$(psql_admin -d loja_otilc -tAc "SELECT to_regclass('public.prova_expand') IS NULL")" == t ]] ||
  falha "a migração da demo apareceu no banco da otilc"
SMOKE_CA_CERT="$ca" BRAND=demo scripts/smoke.sh https://api.demo.localhost https://demo.localhost
ok "demo na tag $TAG_NOVA, otilc sem nenhuma falha"

passo "Migração quebrada: o update para e a api da demo nem reinicia"
api_demo="$(ambiente_limpo docker compose -f "$INFRA_DIR/loja.compose.yml" \
  --env-file "$LOJAS_STORES_DIR/demo.env" ps -q api)"
inicio="$(docker inspect -f '{{.State.StartedAt}}' "$api_demo")"
if LOJAS_SEM_PULL=1 scripts/vps/loja.sh demo update "$TAG_QUEBRADA"; then
  falha "o update com migração quebrada saiu com 0"
fi
[[ "$(docker inspect -f '{{.State.StartedAt}} {{.State.Running}}' "$api_demo")" == "$inicio true" ]] ||
  falha "a api da demo reiniciou"
[[ "$(docker inspect -f '{{.Config.Image}}' "$api_demo")" == "otilc-api:$TAG_NOVA" ]] ||
  falha "a api da demo trocou de imagem"
[[ "$(env_get "$LOJAS_STORES_DIR/demo.env" LOJA_TAG)" == "$TAG_NOVA" ]] || falha "LOJA_TAG mudou"
[[ "$(psql_admin -d loja_demo -tAc "SELECT to_regclass('public.prova_quebrada') IS NULL")" == t ]] ||
  falha "a migração quebrada deixou tabela para trás"
curl -fsS --cacert "$ca" -o /dev/null https://api.demo.localhost/api/health ||
  falha "a demo parou de responder"
ok "update recusado, demo segue na $TAG_NOVA e respondendo"

passo "Loja vinda do Supabase (docs/deploy-vps.md, seção 12)"
# Origem que imita o Supabase: Postgres 17, tabelas do postgres, papéis anon e authenticated com
# GRANT, migrada e com o catálogo da OTILC e um admin. Fica numa rede própria, fora da `lojas`.
# O nome `db` aqui é o da origem descartável, só nesta rede: o guard da seed a trata como local.
docker network create otilc-prova-origem >/dev/null
senha_origem="teste-$(segredo)"
POSTGRES_PASSWORD="$senha_origem" docker run -d --name otilc-prova-origem --network otilc-prova-origem \
  --network-alias db -e POSTGRES_PASSWORD postgres:17-alpine >/dev/null
for _ in $(seq 1 30); do
  docker exec otilc-prova-origem pg_isready -U postgres -h 127.0.0.1 -q && break
  sleep 1
done
origem_psql() { docker exec -i otilc-prova-origem psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
origem_psql <<<'CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;'
origem_url="postgres://postgres:$senha_origem@db:5432/postgres"
DATABASE_URL="$origem_url" docker run --rm --network otilc-prova-origem -e DATABASE_URL \
  -e NODE_ENV=development "otilc-api:$TAG" node /repo/apps/api/dist/db/migrate.js
DATABASE_URL="$origem_url" docker run --rm --network otilc-prova-origem -e DATABASE_URL \
  -e STORE_BRAND=otilc "otilc-seed:$TAG"
origem_psql <<'SQL'
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
INSERT INTO admin_users (email, name, role, password_hash)
  VALUES ('dono@example.test', 'Dono', 'OWNER', 'teste-hash-ficticio');
SQL
scripts/vps/nova-loja.sh migrada STORE_BRAND=otilc LOJA_HOST=migrada.localhost \
  LOJA_HOST_API=api.migrada.localhost LOJA_TLS=internal LOJA_IMAGEM_API=otilc-api \
  LOJA_IMAGEM_WEB=otilc-web-otilc LOJA_IMAGEM_SEED=otilc-seed "LOJA_TAG=$TAG"
# O comando do doc: pg_dump 17 de um lado, pg_restore no container do Postgres das lojas.
DATABASE_URL="$origem_url" docker run --rm -i --network otilc-prova-origem -e DATABASE_URL \
  postgres:17-alpine sh -c 'pg_dump --format=custom --no-owner --no-privileges -n public \
    -n drizzle --dbname="$DATABASE_URL"' |
  infra_compose exec -T postgres pg_restore -U postgres -d loja_migrada --no-owner \
    --role=loja_migrada --clean --if-exists --exit-on-error
contagem='SELECT (SELECT count(*) FROM drizzle.__drizzle_migrations), (SELECT count(*) FROM products),
  (SELECT count(*) FROM orders), (SELECT count(*) FROM admin_users)'
na_origem="$(origem_psql -tA <<<"$contagem")"
no_vps="$(psql_admin -d loja_migrada -tA <<<"$contagem")"
echo "        origem $na_origem | VPS $no_vps (migrações|produtos|pedidos|admins)"
[[ "$na_origem" == "$no_vps" ]] || falha "as contagens não batem depois do restore"
[[ "$(psql_admin -d loja_migrada -tA <<<"SELECT string_agg(DISTINCT tableowner, ',')
  FROM pg_tables WHERE schemaname IN ('public', 'drizzle')")" == loja_migrada ]] ||
  falha "há tabela restaurada que não é do usuário da loja"
[[ "$(psql_admin -d loja_migrada -tA <<<"SELECT count(*) FROM information_schema.role_table_grants
  WHERE table_schema = 'public' AND grantee <> 'loja_migrada'")" == 0 ]] ||
  falha "o restore trouxe GRANT do Supabase"
scripts/vps/loja.sh migrada migrate
[[ "$(psql_admin -d loja_migrada -tA <<<"$contagem")" == "$no_vps" ]] ||
  falha "o migrate depois do restore mudou o banco"
ok "restore do doc com os dados batendo, tabelas do usuário da loja e migrate sem nada a aplicar"

printf '\nProva da spec-043 concluída: tudo certo.\n'
