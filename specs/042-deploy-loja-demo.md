# spec-042 — Deploy da Loja Demo (Render + Vercel), marca explícita em produção

- Papel: infra, backend, docs — ver docs/agents/roles/
- Agente sugerido: Forja (Claude Code); seção do docs/deploy.md pela Faísca
- Depende de: spec-038, spec-039, spec-040, spec-041 (já mergeadas)
- Pode rodar em paralelo com: nenhuma
- Branch: `spec-042-deploy-loja-demo`

## Objetivo

O repositório tem tudo o que o Pedro precisa para pôr a Loja Demo (`STORE_BRAND=demo`) num link público, com a API no Render e a loja na Vercel, sem nada da OTILC na tela. Nenhum ambiente sobe com marca implícita: em produção, sem `STORE_BRAND` a API não sobe e o build da loja falha. Os agentes entregam código, config de deploy, `docs/deploy.md` e a lista de variáveis. O Pedro cria as contas, preenche os segredos e clica nos painéis.

## Contexto

Decisões fechadas no grilling (nota "Grilling deploy da demo", fichário "Fluxo OTILC", 2026-12-07):

- Hoje `STORE_BRAND` ausente vira `otilc` em silêncio (`packages/shared/src/brand/index.ts:9,15-20`). Os Dockerfiles não recebem a marca (`apps/api/Dockerfile:14,27`, `apps/web/Dockerfile:3-5`), o `render.yaml` só tem o serviço `otilc-api` e o serviço web do `docker-compose.yml` (`:89-102`) não recebe `STORE_BRAND`.
- A API lê a marca em runtime (`apps/api/src/config/env.ts:25-28,92-95`). A web lê no servidor (`apps/web/src/lib/brand.ts:8-9`), mas as páginas pré-renderizadas guardam o valor do build. A marca tem que estar presente no build e no runtime da Vercel.
- Banco: projeto Supabase novo e exclusivo da demo (2ª vaga do plano grátis). Nunca o banco da OTILC: o seed faz `TRUNCATE` em pedidos e produtos (`apps/api/src/db/seed.ts:73-125`).
- Pagamento: Mercado Pago em sandbox. A homologação de 2026-10-30 mostrou que a API de Orders recusa token `TEST-` e exige `APP_USR-` de um usuário vendedor de teste. O sandbox não entrega webhook, então o pedido da demo fica pendente até expirar. A regra de MP obrigatório em produção (`env.ts:72-77,88-93`) não muda.
- E-mail: `EMAIL_PROVIDER=log`. Sentry desligado na demo (sem DSN). UptimeRobot num monitor do `/api/health` da demo a cada 5 min, o que também impede o Render free de dormir e o Supabase de pausar.
- Admin: só do Pedro, criado por ele com `npm run admin:create -w @otilc/api` no banco da demo. Nenhuma credencial pública.
- Custo zero: Render free, Vercel Hobby e Supabase free. URLs padrão (`*.onrender.com`, `*.vercel.app`); nenhum nome de serviço, projeto ou subdomínio com "otilc".
- A OTILC não é tocada: o `render.yaml`, o projeto Vercel e o banco dela ficam como estão. O 1º deploy da OTILC continua esperando o pagamento do José. A única mudança que a afeta é a marca obrigatória, documentada no `docs/deploy.md`.
- O `~/otilc-demo/demo.sh` sai de vez quando a demo estiver no ar. Ele não faz parte do repositório e esta spec não o altera.

## Arquivos permitidos

- `apps/api/src/config/env.ts` e o teste dele
- `apps/web/src/lib/brand.ts`, `apps/web/src/lib/brand.test.ts`
- `apps/web/next.config.ts` (só se o guard de build precisar estar ali)
- `apps/web/Dockerfile`, `apps/api/Dockerfile`
- `apps/web/vercel.json` (só se o monorepo exigir; justificar no PR)
- `docker-compose.yml`
- `render.demo.yaml` (novo)
- `apps/api/src/db/seed-data/demo-00.json` (só o estoque)
- `apps/api/src/db/seed.spec.ts` (se o estoque da demo estiver coberto ali)
- `apps/api/src/db/seed.ts` e `apps/api/src/db/seed.spec.ts`: seed remoto só da Loja Demo, com `SEED_REMOTE_TARGET` igual a `<usuário>@<host>` da `DATABASE_URL`, `STORE_BRAND=demo` explícito e `DATABASE_CA_CERT` (rodada 1: o host do pooler do Supabase é da região, e o usuário é que aponta o projeto) (aprovado pela Bússola em 2026-12-07; o guard de banco local barrava o seed no Supabase da demo). O `seed.ts` também lê o estoque do JSON da marca.
- `apps/api/test/store-brand.e2e-spec.ts`: integração do estoque do seed, 20 na demo e 1 na OTILC (aprovado pela Bússola em 2026-12-07)
- `scripts/smoke.sh`
- `apps/api/.env.example`, `apps/web/.env.example` (comentários sobre a marca obrigatória)
- `docs/deploy.md`
- `docs/agents/scorecard.md` (linhas 040 e 041, commit separado)
- `README.md` (só o Roadmap: candidata "pagamento simulado na demo")
- `README.md:135`, o parágrafo da marca no `docker compose` (aprovado pela Bússola em 2026-12-07: o texto antigo dizia que o Dockerfile da loja não recebia `STORE_BRAND`)

## Fora do escopo

- `render.yaml` da OTILC, o projeto Vercel e o banco da OTILC.
- `packages/shared/src/**` (contrato): o guard da marca fica em `env.ts` e em `apps/web/src/lib/brand.ts`.
- Modo de pagamento simulado (vai para o Roadmap como candidata), Pix desligado em produção, Resend, Sentry na demo, domínio próprio.
- `.github/workflows/**` e os checks obrigatórios do ruleset. Se o guard da marca quebrar o build do CI sem mexer no workflow, pare e avise a Bússola.
- Qualquer comando contra banco que não seja o local, e qualquer credencial, DSN ou URL real no repositório (só placeholders).
- `~/otilc-demo/demo.sh`.

## Critérios de aceite

- [ ] API: com `NODE_ENV=production` e `STORE_BRAND` ausente ou vazio, o boot falha com mensagem clara em `env.ts`; fora de produção o padrão `otilc` continua. Teste unitário dos dois casos.
- [ ] Web: com `VERCEL=1` ou `NODE_ENV=production` no build, `STORE_BRAND` ausente faz o `next build` falhar com mensagem clara; `npm run dev` e os testes seguem sem a var. O e2e:web e o CI (que já buildam por marca) seguem verdes sem mudar workflow. Teste unitário do guard.
- [ ] `apps/web/Dockerfile` tem `ARG STORE_BRAND` sem default, repassado a `ENV`, e o build falha se ele vier vazio. `docker compose build web` com `STORE_BRAND=demo` gera a loja da demo, e o serviço web do compose recebe a marca no build e no runtime.
- [ ] `render.demo.yaml` declara o serviço `loja-demo-api` (docker, plano free, branch `main`, health `/api/health`), `STORE_BRAND=demo` e `EMAIL_PROVIDER=log` fixos, e os segredos com `sync: false` (`DATABASE_URL`, `DATABASE_CA_CERT`, `WEB_ORIGIN`, `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`), sem `SENTRY_DSN`. A Forja confirma na doc do Render (Context7 ou site oficial) que o Blueprint aceita caminho próprio e se o plano free tem `preDeployCommand`; se não tiver, a migração vira passo documentado e o PR registra a decisão com a fonte.
- [ ] Estoque das variações da demo no seed sobe para 20; o seed da OTILC não muda. `npm run test:e2e` verde.
- [ ] `scripts/smoke.sh` ganha um modo demo (ex.: `BRAND=demo scripts/smoke.sh <url-api> <url-loja>`) que busca `/api/health`, a home e uma página de produto e falha se aparecer "OTILC" ou "otilc" no HTML, nos headers ou no `<title>`. O modo da OTILC segue como está.
- [ ] `docs/deploy.md` ganha a seção "Loja Demo": projeto Supabase exclusivo (2ª vaga do grátis; nunca o banco da OTILC), Blueprint pelo `render.demo.yaml`, projeto Vercel com root `apps/web` e `STORE_BRAND=demo` em build e runtime, migração, seed com aviso do `TRUNCATE`, passo de "resetar a demo", admin pelo `admin:create` (só o Pedro), MP sandbox com a nota da homologação de 2026-10-30 (`APP_USR-` de vendedor de teste, `TEST-` recusado, sem webhook, pedido pendente até expirar), `EMAIL_PROVIDER=log`, sem Sentry, monitor UptimeRobot no `/api/health`, smoke em modo demo, a ressalva do Vercel Hobby e a tabela de variáveis (nome, serviço, valor ou "segredo do Pedro"). A seção da OTILC passa a dizer que `STORE_BRAND=otilc` é obrigatório no Render e na Vercel.
- [ ] Nenhum arquivo novo ou alterado contém credencial, DSN, project ref ou URL real; só placeholders.
- [ ] Scorecard: linhas 040 e 041 como estão nas notas, com Uso "040+041 conjunto: Maestro US$ 17,91 equiv. em 1 dia; agentes sem medição", em commit separado.
- [ ] Roadmap do README com a candidata "pagamento simulado só na Loja Demo".
- [ ] `npm run format:check && npm run typecheck && npm test && npm run test:e2e` verdes; `npm run test:e2e:web` verde nas duas marcas.

## Notas para o revisor

- O guard da marca muda o boot da API e o build da loja: veja se nenhum caminho de produção ainda cai em `otilc` sem a var e se dev, testes e CI seguem funcionando sem mudar workflow.
- O `render.demo.yaml` não pode carregar segredo nem apontar para nada da OTILC.
- O smoke em modo demo é a prova de "nada da OTILC no ar". Ele tem que falhar de verdade quando a marca vazar (teste com a loja buildada como `otilc`).
- 2ª revisão pela Faísca (config de deploy e regra de boot). A Faísca também escreve a seção "Loja Demo" do `docs/deploy.md`, em commit próprio na mesma branch, depois que a Forja fechar nomes e variáveis.
