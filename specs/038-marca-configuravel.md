# spec-038 — Marca configurável: contrato, API, seed da Loja Demo e CI

- Papel: backend (contrato compartilhado, auth, pagamento, infra de CI) — ver docs/agents/roles/
- Agente sugerido: Forja (Claude Code)
- Depende de: nenhuma
- Pode rodar em paralelo com: spec-039 (web da marca configurável, Faísca), depois que o contrato de marca desta spec estiver no PR
- Branch: `spec-038-marca-configuravel`

## Objetivo

A API e o seed sobem com `STORE_BRAND=otilc` (padrão, igual a hoje) ou `STORE_BRAND=demo` ("Loja Demo", marca fictícia neutra). Na demo, nada que o cliente vê pela API mostra a OTILC: e-mail de confirmação, descrição do pagamento no Mercado Pago, catálogo do seed e cookie do admin. O pacote de marca fica em `packages/shared` para a web usar na spec-039.

## Contexto

- Pedido do Pedro (2026-12-05): deixar o OTILC vendável para outras marcas com uma Loja Demo neutra. As 15 recomendações da nota "Grilling marca configurável" (fichário "Fluxo OTILC") foram aceitas. O trabalho foi dividido em duas specs: esta (Forja) cobre contrato, API, seed e CI; a spec-039 (Faísca) cobre a web e o e2e de "sem vestígio" no navegador.
- Reconhecimento da Formiga em main a5b3442:
  - Não existe módulo central de config nem de tema. A env da API é validada com Zod em `apps/api/src/config/env.ts`.
  - `order-confirmation.template.ts:71` tem "OTILC" fixo no HTML. O assunto (`:46`) não cita a marca. O remetente vem de `EMAIL_FROM`.
  - `mercadopago.client.ts:267` monta a descrição "Pedido OTILC #{n}", que o comprador vê no app do Mercado Pago. Ela é assertada em `mercadopago.client.spec.ts:109`, o único teste que verifica a marca.
  - `main.ts:9` registra o log "API da OTILC".
  - O cookie de sessão do admin se chama `otilc_admin`.
  - Seed: `apps/api/src/db/seed.ts` + `seed-data/drop-00.json`, com 17 produtos e 5 categorias. As imagens ficam em `apps/web/public/products/<img>-{400,800}.webp`. O campo `brand` do produto é o rótulo da peça, não a marca da loja.
  - "Condição da peça" já é opcional em todas as camadas (`catalog.ts:5` nullable, `schema.ts:70` NULL com CHECK). O liga/desliga é só de exibição, então banco e API não mudam por causa dele.
  - O smoke do job `compose` espera o produto "Air Jordan 3 Retro" (`ci.yml:167`).

## Regras

### Pacote de marca (contrato, em `packages/shared/src/brand/`)

Mudança de contrato autorizada por esta spec, só neste diretório e no export do índice do shared.

- `brandSchema` (Zod) descreve uma marca. O mínimo:
  - `slug` e `name`.
  - `tagline`, opcional.
  - Textos de apresentação usados pela web: título e descrição do site, texto do hero, rótulo acessível da home e do painel, texto do login do admin.
  - `palette`: os valores dos tokens CSS que hoje estão em `globals.css`, mais o `themeColor`.
  - `assets`: caminhos relativos a `/brands/<slug>/` para logo, logo pequeno, favicon e apple-touch-icon, mais imagens opcionais como o olho.
  - `features`: `condition`, `liveEye` e `brandStory`, todos booleanos.
- `otilc.ts` reproduz exatamente os textos, a paleta e os assets de hoje, com as três features ligadas.
- `demo.ts` define "Loja Demo": tagline neutra, paleta grafite com um acento só e as três features desligadas. Os textos são curtos, neutros e em pt-BR, e o Pedro aprova no PR.
- `resolveBrand(value: unknown)` devolve o pacote: sem valor, `otilc`; valor desconhecido lança erro.
- Antes de abrir o PR, a Forja manda os campos do contrato à Faísca (pela Bússola) para confirmar que cobrem o que a web precisa. A Faísca não começa a 039 antes disso.

### API

- `STORE_BRAND` entra no `envSchema` como `otilc` | `demo`, padrão `otilc`, e no `apps/api/.env.example` com `otilc`. Valor inválido derruba a API no boot.
- O template do e-mail de confirmação recebe o nome da marca do pacote ativo no lugar do "OTILC" fixo. Na OTILC o resultado continua idêntico ao de hoje.
- A descrição do pagamento vira `Pedido {brand.name} #{n}`. Na OTILC continua "Pedido OTILC #42".
- O log de boot do `main.ts` fica neutro, sem nome de marca.
- O cookie `otilc_admin` passa a se chamar `admin_session` nas duas marcas. Isso desloga o admin uma vez, sem migração de sessão. Se a web lê o nome do cookie em algum lugar (middleware, lib), a troca do nome entra aqui também e não muda mais nada na web.

### Seed da Loja Demo

- `seed.ts` escolhe o arquivo pela `STORE_BRAND`: `drop-00.json` na OTILC e `demo-00.json` na demo.
- `demo-00.json` traz de 8 a 12 produtos fictícios e genéricos (camiseta, moletom, boné, calça...), em categorias próprias. Nenhum nome de marca real aparece. O campo `brand` de todo produto é "Loja Demo" e a condição é `null`.
- As imagens referenciadas ficam em `demo/<nome>` (servidas como `/products/demo/<nome>-{400,800}.webp`). A Faísca cria os arquivos na spec-039; esta spec só define os nomes.

### CI

- No job `compose` de `.github/workflows/ci.yml`, entra uma matriz `STORE_BRAND: [otilc, demo]`. O smoke espera "Air Jordan 3 Retro" na OTILC e um produto fixo do `demo-00.json` na demo, e verifica que a resposta do catálogo demo não casa com `/OTILC/i`.
- Os outros jobs não mudam. O build e o e2e-web da demo entram na spec-039.
- Continuam 8 jobs, todos verdes.

### Scorecard

Em commit separado, em `docs/agents/scorecard.md`:

- Linha 036: uso de ~3% da semana (de 23% para 26%), com dados da nota "spec-036".
- Linha 037: "feita fora do time, PR #56, uso não medido".

## Arquivos permitidos

Somente estes caminhos podem ser criados ou alterados:

- `packages/shared/src/brand/**` (novo) e o export em `packages/shared/src/index.ts`, mais os testes `node:test` do pacote de marca
- `apps/api/src/config/env.ts` e o `.spec.ts` dele
- `apps/api/src/email/order-confirmation.template.ts` e o `.spec.ts` dele, além do ponto do módulo de e-mail que passa a marca ao template
- `apps/api/src/payments/mercadopago.client.ts` e `mercadopago.client.spec.ts` (só a descrição e o teste dela)
- `apps/api/src/main.ts` (só o log)
- Os arquivos da API que definem ou leem o cookie do admin, com os testes deles (só o nome do cookie)
- O ponto da web que lê o nome do cookie, se existir (só o nome)
- `apps/api/src/db/seed.ts` e `apps/api/src/db/seed-data/demo-00.json` (novo)
- `apps/api/test/**` (só para cobrir a marca demo, o seed demo e o cookie novo)
- `apps/api/.env.example`
- `docker-compose.yml` (só para repassar `STORE_BRAND`, se o job `compose` precisar)
- `.github/workflows/ci.yml` (só a matriz e o smoke do job `compose`; mudança de workflow autorizada por esta spec)
- `README.md` (como subir a Loja Demo localmente)
- `docs/agents/scorecard.md` (linhas 036 e 037, commit separado)
- `specs/038-marca-configuravel.md`
- `apps/api/src/payments/payments.module.ts` (só passar a marca ao cliente)
- `docs/api/admin.md` (só o nome do cookie em :11 e :89; mudança de contrato autorizada por esta spec)
- `docs/adr/0002-autenticacao-admin.md` (só uma nota datada no fim)

## Fora do escopo

- Tudo da web além do nome do cookie: tokens, componentes, assets, wordmark, toggle de condição, imagens do seed demo e e2e no navegador (spec-039).
- Renomear `@otilc/*`, o banco `otilc`, as chaves `otilc:*` ou o repositório.
- Mudar `apps/api/src/db/schema.ts` e `apps/api/drizzle/**`. Nenhuma tabela nem endpoint muda.
- Deploy da demo, `render.yaml` e qualquer credencial.
- Script de setup por cliente.
- Dependência nova.

## Critérios de aceite

- [ ] `node:test` no shared: `otilc` e `demo` passam no `brandSchema`; `resolveBrand(undefined)` devolve `otilc`; `resolveBrand('x')` lança erro.
- [ ] `node:test` no shared: nenhum texto do pacote `demo`, percorrido recursivamente, casa com `/OTILC/i`, `/veja além/i` ou `/tilc/i`, e a paleta demo não repete nenhum valor da paleta `otilc`.
- [ ] Unitário da env: sem `STORE_BRAND` carrega `otilc`; `STORE_BRAND=demo` carrega `demo`; valor inválido falha ao carregar.
- [ ] Unitário do template: com `otilc`, assunto, HTML e texto continuam idênticos aos de hoje; com `demo`, contêm "Loja Demo" e nenhum casa com `/OTILC/i`.
- [ ] Unitário do cliente MP: a asserção "Pedido OTILC #42" continua valendo na OTILC, e a demo gera "Pedido Loja Demo #42".
- [ ] e2e: com o seed demo, o catálogo devolve só produtos do `demo-00.json`, entre 8 e 12, com `brand` igual a "Loja Demo" e nenhum campo que case com `/OTILC/i`.
- [ ] e2e: o login do admin grava `admin_session`, as rotas do painel aceitam esse cookie e um cookie `otilc_admin` não autentica.
- [ ] O log de boot não contém nome de marca.
- [ ] Testes de concorrência e de estoque existentes intactos.
- [ ] Job `compose` verde nas duas marcas; CI com os 8 jobs verdes no PR.
- [ ] `npm run format:check && npm run typecheck && npm test && npm run test:e2e` verdes.

## Notas para o revisor

- Confira que a OTILC não mudou: textos do e-mail, descrição do MP e seed iguais aos de hoje, e `STORE_BRAND` ausente cai em `otilc`.
- Confira que um `STORE_BRAND` inválido não cai em silêncio em marca nenhuma.
- A troca do cookie mexe em auth: confira as flags (`HttpOnly`, `Secure`, `SameSite`) iguais às de hoje e nenhum caminho que ainda leia `otilc_admin`.
- A descrição do MP mexe em pagamento: confira que só o texto mudou.
- Auth e pagamento: segunda revisão da Faísca e leitura do diff inteiro pelo Pedro.
