# spec-043 — Várias lojas no mesmo VPS (stack multi-loja com Docker e Caddy)

- Papel: infra, backend, docs — ver docs/agents/roles/
- Agente sugerido: Forja (Claude Code); `docs/deploy-vps.md` pela Faísca
- Depende de: spec-042 (mergeada)
- Pode rodar em paralelo com: nenhuma. A spec-044 (backup cifrado no R2, restore testado, retenção e alerta) vem logo depois e usa a infraestrutura desta.
- Branch: `spec-043-vps-multi-loja`

## Objetivo

O repositório tem tudo para rodar N lojas no mesmo host Docker: uma infraestrutura compartilhada (Caddy com HTTPS automático e um Postgres) e um projeto compose por loja, cada um com a sua `STORE_BRAND`, o seu banco e usuário isolados, os seus segredos e o seu domínio. Um arquivo de configuração e um comando por loja sobem, atualizam (com migração) e operam aquela loja sem derrubar as outras. A prova roda localmente e no CI: otilc e demo lado a lado, isoladas, com smoke de cada uma por HTTPS. Os agentes entregam código, compose, scripts, workflows e docs. VPS, DNS, GHCR, R2 e credenciais reais são do Pedro.

## Contexto

Decisões fechadas no grilling (nota "Grilling hospedagem em VPS", fichário "Fluxo OTILC", 2026-12-09). Motivo de negócio: a "loja pronta" (R$ 199/mês por loja) só fecha a conta com todas as lojas num VPS de ~R$ 30 a 60/mês.

- **Postgres no VPS**, um único container, com **um banco e um usuário por loja** e `REVOKE CONNECT ... FROM PUBLIC`. Nada de schema por loja: as migrações (`apps/api/drizzle/0000-0008`) assumem `public` e não há `search_path`.
- **SSL do banco:** hoje a API exige `DATABASE_CA_CERT` em produção (`apps/api/src/db/client.ts:15-41`, `apps/api/src/config/env.ts:100-105`). Entra a var `DATABASE_SSL`, que aceita só o valor `disable`, escrito por extenso. Com ela, a API conecta sem SSL em produção (rede Docker privada, porta do Postgres nunca publicada). Sem ela, vale a regra de hoje. Qualquer outro valor derruba o boot.
- **Caddy** como proxy reverso e TLS (Let's Encrypt em produção, `tls internal` na prova local). Só o Caddy publica portas (80 e 443).
- **Domínios:** loja em `<domínio>` (ou `www.`) e API em `api.<domínio>`, roteados por host no Caddy. Nada muda em CORS (`WEB_ORIGIN`), no cookie admin (`admin-auth.controller.ts:59-66`) nem em `NEXT_PUBLIC_API_URL`: é o mesmo desenho do Render/Vercel.
- **Imagens:** a da API é uma só para todas as lojas. A da web é uma por loja, porque `STORE_BRAND`, `NEXT_PUBLIC_API_URL` e `API_URL` entram no build (`apps/web/Dockerfile:3-10`). Nada se builda no VPS: o build do Next come 1,5 a 2 GB de RAM. Um workflow novo `release.yml` (disparo manual, `workflow_dispatch`) builda e publica no GHCR privado, com tag pelo SHA do commit, para dar rollback.
- **Estrutura:** um compose de infraestrutura (caddy e postgres) na rede Docker externa `lojas`, e um projeto compose por loja (`name: loja-<slug>`, serviços `api`, `web` e `migrate`) lendo `stores/<slug>.env`, que fica fora do git. O repositório traz só um `example.env` com valores fictícios.
- **Atualização de uma loja:** `pull` das imagens da tag pedida, `run --rm migrate` e só então `up -d api web`. A loja atualizada fica alguns segundos fora e as outras não sentem. Se a migração falhar, o script para e a loja segue na versão anterior. Regra nova, documentada: migração tem de ser compatível com a versão anterior da API (expand/contract). Sem blue-green nesta spec. O backup antes da migração entra na spec-044. Até lá o script deixa um gancho comentado no ponto certo.
- **Isolamento de recursos:** limite de memória e CPU por container e rotação de log do Docker (`json-file` com `max-size`/`max-file`) em todos os serviços.
- **Jobs em processo** (expiração de reservas, reconciliação, outbox) rodam uma vez por loja, com uma instância de API por loja. Não muda nada.
- **Seed:** o guard do seed recusa host não local (`apps/api/src/db/seed.ts:36-115`) e o seed remoto exige CA. Se isso barrar a prova local, **pare e consulte a Bússola** antes de afrouxar qualquer guard.
- **Fora da demo pública:** `render.yaml`, `render.demo.yaml` e `docs/deploy.md` (fora um link) não mudam. A demo continua no Render + Vercel. O 1º deploy do José vai direto ao VPS se a 043 e a 044 mergearem antes do go-live dele. O `deploy-vps.md` traz o caminho de migração Render/Supabase → VPS (pg_dump/restore) para o caso contrário.
- **CI:** nenhum job existente muda de nome (`qualidade`, `integracao`, `build`, `e2e-web` e `compose` seguem iguais; nenhum check obrigatório do ruleset `otilc-rules` muda). Entra um job novo `vps` no `ci.yml`, fora dos checks obrigatórios. O Pedro decide depois se ele entra no ruleset. O `release.yml` também fica fora dos checks.

## Arquivos permitidos

- `infra/vps/**` (novo): compose da infraestrutura, compose por loja, Caddyfile (ou trechos por loja), `stores/example.env`, init do Postgres se precisar
- `scripts/vps/**` (novo): `nova-loja.sh`, `loja.sh` (`up`, `update <tag>`, `migrate`, `seed`, `admin`, `logs`, `down`), `test-local.sh` (a prova)
- `scripts/smoke.sh`: só para aceitar CA própria (ex.: var `SMOKE_CA_CERT`) ou resolução de host local, sem mudar o comportamento atual
- `apps/api/src/config/env.ts` e o teste dele: `DATABASE_SSL`
- `apps/api/src/db/client.ts` e o teste dele (novo, se não existir): conexão sem SSL com `DATABASE_SSL=disable`
- `apps/api/.env.example`: `DATABASE_SSL` comentada
- `apps/api/src/db/seed.ts` e `apps/api/src/db/seed.spec.ts` (aprovado pela Bússola em 2026-12-09): no banco remoto, `DATABASE_SSL=disable` vale no lugar do `DATABASE_CA_CERT`, só com o valor exato e a mesma validação da API; `STORE_BRAND=demo` e `SEED_REMOTE_TARGET` seguem obrigatórios. O alias `db` para a OTILC existe só no `test-local.sh`
- `.github/workflows/ci.yml`: **só** o job novo `vps`; os jobs existentes não mudam
- `.github/workflows/release.yml` (novo)
- `.gitignore`: `infra/vps/stores/*.env`, exceto `example.env`, e `infra/vps/caddy/sites/*.caddy` (sites gerados pelo `loja.sh`; aprovado pela Bússola em 2026-12-09)
- `docs/deploy-vps.md` (novo, Faísca), `docs/deploy.md` (só um link para o deploy-vps.md), `README.md` (só o Roadmap e um link)
- `docs/agents/scorecard.md`: linha da spec-042, em commit separado
- `specs/043-vps-multi-loja.md`

Precisou mexer em Dockerfile, `docker-compose.yml` de desenvolvimento, seed ou qualquer outro caminho? Pare e fale com a Bússola.

## Fora do escopo

- Backup, restore, retenção e alerta de backup (spec-044)
- Contratar, acessar ou configurar o VPS real, DNS, GHCR, R2 ou painéis; criar segredo real
- `render.yaml`, `render.demo.yaml`, `docker-compose.yml` de desenvolvimento e os jobs existentes do CI
- Marca nova por cliente (registro em `packages/shared`): vai para o backlog
- Blue-green, réplica de API, Prometheus/Grafana, certificado TLS no Postgres
- Script que mexa no sistema do host (firewall, SSH, pacotes): só checklist no `deploy-vps.md`

## Critérios de aceite

- [ ] `DATABASE_SSL`: testes unitários cobrem (a) produção sem CA e sem a var → boot falha, como hoje; (b) produção com `DATABASE_SSL=disable` e sem CA → sobe, e o pool é criado sem `ssl`; (c) qualquer outro valor (`false`, `0`, `off`, vazio) → boot falha com mensagem clara; (d) com CA e sem a var, nada muda.
- [ ] `scripts/vps/nova-loja.sh <slug>` valida o slug (`/^[a-z0-9-]+$/`), cria banco e usuário com senha aleatória gerada na hora, aplica `REVOKE CONNECT ON DATABASE ... FROM PUBLIC`, grava `infra/vps/stores/<slug>.env` com permissão 600 e recusa sobrescrever uma loja que já existe.
- [ ] `scripts/vps/test-local.sh` sobe a infraestrutura e as lojas otilc e demo (imagens buildadas localmente, hosts `otilc.localhost`, `api.otilc.localhost`, `demo.localhost`, `api.demo.localhost`, `tls internal`) e passa em tudo isto:
  - `scripts/smoke.sh` verde por HTTPS em cada loja, com a demo em modo demo (falha se aparecer "OTILC")
  - o usuário do banco da demo **não** conecta no banco da otilc, e vice-versa (o teste espera a falha)
  - `docker ps` mostra portas publicadas só no Caddy (80/443)
  - todo container de loja tem limite de memória e rotação de log (conferido com `docker inspect`)
  - `loja.sh demo update <tag>` com migração roda enquanto um laço consulta `/api/health` da otilc a cada segundo, com zero falhas na otilc
  - uma migração forçada a falhar faz o `update` sair com código ≠ 0 sem reiniciar a api da loja (a versão anterior continua respondendo)
- [ ] Job `vps` no `ci.yml` roda o `test-local.sh` e passa. Os nomes dos jobs existentes não mudam (conferir com `git diff` no `ci.yml`).
- [ ] `release.yml`: só `workflow_dispatch` (inputs: lista de lojas com marca e domínio da API), builda a imagem da API e a da web de cada loja e publica no GHCR com tag pelo SHA. `permissions` mínimas (`contents: read`, `packages: write`), só o `GITHUB_TOKEN`, actions fixadas como no `ci.yml`. Não entra nos checks obrigatórios.
- [ ] `docs/deploy-vps.md` (Faísca) cobre: tamanho mínimo do VPS (2 vCPU, 4 GB, 80 GB, São Paulo), checklist de endurecimento executado pelo Pedro (SSH só com chave, sem root, firewall 22/80/443, atualizações automáticas, fail2ban, alerta de disco), DNS de cada loja (raiz/www + api), login no GHCR, 1º deploy da infraestrutura, loja nova, atualização, rollback para a tag anterior, regra de migração expand/contract, seed e `admin:create` por loja, migração de uma loja do Render/Supabase para o VPS, monitoramento (UptimeRobot por loja e Sentry opcional) e o aviso de que backup vem na spec-044. Passa pelo humanizer.
- [ ] Nenhum segredo no repositório: `example.env` com valores fictícios (`example.com`, senhas com prefixo `teste-`), `stores/*.env` no `.gitignore`, gitleaks e Semgrep verdes.
- [ ] Linha da spec-042 no `docs/agents/scorecard.md`, coluna Uso: "040+041+042 conjunto ~22% da semana (não separável); fim da 042: sessão 35%, semana 35% (13% no fim da 038/039)".
- [ ] `npm run format:check && npm run typecheck && npm test` e `npm run test:e2e` verdes. CI inteiro verde.

## Notas para o revisor

- **Segurança e banco (2ª revisão da Faísca; o Pedro lê o diff inteiro):** `DATABASE_SSL=disable` relaxa uma regra de produção. Confira que só o valor exato passa, que nenhum compose publica a porta do Postgres e que o isolamento entre bancos é real (REVOKE + teste que espera a falha).
- Segredos: o `nova-loja.sh` não imprime a senha gerada nem a deixa em log ou em histórico de shell; o `.env` sai com 600.
- `release.yml`: permissões mínimas, nada de `pull_request_target`, nenhum segredo além do `GITHUB_TOKEN`; imagem da web carrega só valores públicos (`NEXT_PUBLIC_*`, marca, URL interna da API).
- Atualização sem derrubar as outras lojas: o teste do laço de health tem de existir e rodar no CI, não só no texto.
- Escopo: os jobs existentes do `ci.yml` e os Dockerfiles ficam intactos.
