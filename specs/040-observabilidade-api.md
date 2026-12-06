# spec-040 — Observabilidade básica da API: logs JSON, correlação, redact e Sentry

- Papel: backend, seguranca — ver docs/agents/roles/
- Agente sugerido: Forja (Claude Code)
- Depende de: nenhuma
- Pode rodar em paralelo com: spec-041 (web e docs). O contrato entre as duas está em "Contrato com a spec-041"
- Branch: `spec-040-observabilidade-api`

## Objetivo

Toda linha de log da API sai em JSON. Cada linha de uma requisição traz o mesmo id de correlação, que volta no cabeçalho `x-request-id`, e cada rodada de job traz o nome do job e um `runId`. Nenhum dado sensível chega ao log nem ao Sentry, e um teste prova isso. Sem `SENTRY_DSN`, o Sentry não inicializa.

## Contexto

- O Pedro aceitou as 16 recomendações da nota "Grilling observabilidade básica" (fichário "Fluxo OTILC") em 2026-12-05. Esta spec cobre a API; a spec-041 cobre a loja e o `docs/deploy.md`.
- Métricas RED, OpenTelemetry e tracing ficam para specs futuras. Nada vai para produção nesta spec.
- Reconhecimento da Formiga em main fada836:
  - O Nest é criado em `bootstrap.ts:10-12` com o logger padrão (`['log','warn','error']`, desligado em test). `main.ts:9,13` usa `console`.
  - Há 13 `new Logger(...)`: `orders.service.ts:18`, `order-stock.ts:33`, `order-expiration.service.ts:13`, `email-sender.ts:113`, `email-outbox.service.ts:52`, `admin-session-cleanup.service.ts:8`, `admin-auth.service.ts:19`, `mercadopago-webhook.service.ts:36`, `payment-reconciliation.service.ts:67`, `payment-transition.service.ts:55`, `mercadopago.client.ts:254`, `pix.service.ts:33`, `admin-alerts.service.ts:17`.
  - Não existe middleware nem interceptor de log ou de request id. O único middleware é o `AdminOriginMiddleware` (`admin-origin.middleware.ts:13`). Também não existe exception filter global.
  - Os jobs usam `setInterval` com skipIfRunning e `unref`, e ficam desligados em `NODE_ENV=test`: expiração (`order-expiration.service.ts:29`), conciliação (`payment-reconciliation.service.ts:84`), outbox de e-mail (`email-outbox.service.ts:69`) e limpeza de sessão (`admin-session-cleanup.service.ts:18`).
  - `/api/health` fica em `health.controller.ts:7-19` (`select 1`, 503 se falhar) e é o `healthCheckPath` do `render.yaml:16`.
  - O Mercado Pago manda `x-request-id` no webhook (`webhook-signature.ts:6`). Esse valor entra na validação da assinatura e é a chave de idempotência (`payment-transition.service.ts:334`).
  - Campos sensíveis: cookie `admin_session` (`session-token.ts:5`), `x-signature` (`mercadopago-webhook.controller.ts:23`), corpo do webhook (controller `:30`, service `:60`), `customer_email` e `customer_phone` (`schema.ts:138-139`). Hoje nenhum serviço loga esses dados. A exceção é o CLI `create-admin.ts:74`, que loga o e-mail do admin.
  - Testes que tocam log: `email-sender.spec.ts:41-42,124-156`, `mercadopago.client.spec.ts:71,435-482` e os e2e `email-confirmation.e2e-spec.ts:83-93`, `payment-reconciliation.e2e-spec.ts:65,154,540-542` e `admin-alerts.e2e-spec.ts:51`.

## Contrato com a spec-041

- A API lê o id de correlação de `x-correlation-id` e, se não vier, de `x-request-id`. O id só é aceito se casar com `/^[A-Za-z0-9._-]{1,128}$/`; fora disso, ou sem cabeçalho, a API gera um `crypto.randomUUID()`.
- A resposta sempre leva o id em `x-request-id`.
- A loja (spec-041) manda o id dela em `x-request-id` nas chamadas feitas no servidor. O formato que ela gera (UUID) passa na regex acima.
- Nomes de variáveis: `LOG_LEVEL` e `SENTRY_DSN` na API, `NEXT_PUBLIC_SENTRY_DSN` na web. O release vem de `RENDER_GIT_COMMIT` (API) e `VERCEL_GIT_COMMIT_SHA` (web).

## Regras

### Logs

- Dependências novas: `nestjs-pino`, `pino-http` e `pino`, com a justificativa no PR (nome, motivo, alternativa considerada). Os ids usam `crypto.randomUUID()` do Node, sem a lib `uuid`. Não entra `pino-pretty`: o log é JSON em todos os ambientes.
- O nível vem de `LOG_LEVEL`, validado (Zod ou o padrão de config que já existe na API), com padrão `info`. Em `NODE_ENV=test` o log continua silencioso, como hoje, exceto nos testes que capturam a saída de propósito.
- O pino passa a ser o logger da aplicação (`app.useLogger`). Os 13 `new Logger(...)` do `@nestjs/common` não são reescritos: eles passam a sair em JSON com `context` e, dentro de uma requisição, com o id de correlação via AsyncLocalStorage.
- `main.ts` troca o `console` por log JSON, inclusive na falha de boot.
- O log automático de requisição leva só método, caminho sem query string, status, duração, id de correlação e user-agent. Ele nunca leva corpo nem o conjunto de cabeçalhos.
- A resposta 2xx de `/api/health` não entra no log automático. Uma resposta 503 do health continua sendo logada.

### Webhook do Mercado Pago

- Na rota do webhook, o `x-request-id` que chega pertence ao MP. Ele continua intacto para a assinatura e a idempotência, e vai para o log no campo `mpRequestId`. O id de correlação dessa requisição é sempre um UUID novo, mesmo que venha `x-correlation-id`.
- Nada muda no fluxo de validação da assinatura nem na chave de idempotência. Os testes atuais do webhook ficam como estão.

### Redact

- Além da allowlist acima, o `redact` do pino mascara em qualquer log os caminhos `authorization`, `cookie`, `set-cookie`, `x-signature`, `password`, `senha`, `token`, `accessToken`, `access_token`, `customer_email`, `customerEmail`, `customer_phone`, `customerPhone`, `email`, `phone` e `payer`, inclusive aninhados um nível.
- `create-admin.ts:74` passa a mascarar o e-mail (ex.: `p***@example.com`).

### Jobs

- Um helper pequeno roda cada rodada de job dentro de um contexto com `job` (nome fixo) e `runId` (UUID). Toda linha da rodada traz os dois, incluindo as de serviços chamados por ela (ex.: `payment-transition` dentro da conciliação).
- Rodada sem trabalho não gera log.
- A lógica dos jobs (skipIfRunning, locks, intervalos, desligamento em test) não muda.

### Sentry

- Dependência nova: `@sentry/nestjs`, com justificativa no PR. A alternativa considerada é o GlitchTip, que aceita o mesmo SDK; trocar depois é só trocar o DSN.
- Sem `SENTRY_DSN`, o `Sentry.init` não é chamado. Dev, testes e CI rodam sem rede.
- Configuração: `sendDefaultPii: false`, `tracesSampleRate: 0`, release de `RENDER_GIT_COMMIT` quando existir, ambiente de `NODE_ENV`. Os breadcrumbs de console e HTTP não levam URL com query nem corpo.
  - Desvio aprovado pela Bússola (2026-12-05): o `@sentry/nestjs` 11.23 não tem mais `sendDefaultPii`. No lugar dele entra `dataCollection` com tudo desligado (usuário, cookies, cabeçalhos, corpos, query e variáveis de frame), e um teste com o SDK real e transporte falso prova que o evento de um 5xx sai sem cookie, cabeçalho, corpo, query nem usuário.
- `beforeSend` remove `request.cookies`, `request.headers`, `request.data`, `request.query_string` e `user`, e passa mensagens e `extra` pelo mesmo redact dos logs.
- Vão para o Sentry: exceções não tratadas, respostas 5xx e falhas de rodada de job (com as tags `job` e `run_id`). Erros 4xx não vão. Todo evento de requisição leva a tag `correlation_id`.
- O corpo das respostas de erro da API não muda. O id só sai no cabeçalho.

### Env, deploy e scorecard

- `apps/api/.env.example` ganha `LOG_LEVEL=info` e `SENTRY_DSN=` vazio, com comentário dizendo que o DSN real é do Pedro e fica só no painel do Render.
- `render.yaml` ganha `LOG_LEVEL` e `SENTRY_DSN` (`sync: false`). As outras variáveis que já faltam ali ficam fora desta spec.
- `docs/agents/scorecard.md` ganha a linha conjunta das specs 038 e 039, num commit separado: número "038+039", PRs #58 e #59, uso "uso conjunto 038+039, semana terminou em 13%, início não medido". Os demais campos vêm das notas "spec-038 Marca configurável" e "spec-039 Marca configurável na web"; o que não estiver lá fica n/d.

## Arquivos permitidos

- `apps/api/src/**`, exceto `apps/api/src/db/schema.ts`
- `apps/api/test/**`
- `apps/api/package.json`, `package-lock.json`
- `apps/api/.env.example`
- `render.yaml`
- `docs/agents/scorecard.md` (só a linha 038+039)
- `specs/040-observabilidade-api.md`

## Fora do escopo

- Loja (`apps/web/**`) e `docs/deploy.md`: são da spec-041.
- `packages/shared/**`, `apps/api/src/db/schema.ts`, `apps/api/drizzle/**` e `docs/api/**`.
- `.github/workflows/**`: nada de job novo nem mudança de checks obrigatórios.
- Métricas, OpenTelemetry, tracing, upload de source maps, `pino-pretty`.
- Criar conta, projeto ou DSN no Sentry, ou qualquer acesso a produção.
- Mudar o comportamento de pedidos, estoque, pagamentos, e-mail ou sessão.

## Critérios de aceite

- [ ] Teste e2e: um `POST /api/orders` com `x-correlation-id: teste-corr-1` devolve `x-request-id: teste-corr-1`, e as linhas de log capturadas dessa requisição, inclusive a do `orders.service`, trazem esse id.
- [ ] Teste e2e: sem cabeçalho, a resposta traz um UUID em `x-request-id`; com um id fora da regex (ex.: com quebra de linha ou 200 caracteres), a API gera um UUID novo.
- [ ] Teste e2e do webhook: o `x-request-id` do MP continua validando a assinatura e deduplicando, aparece no log como `mpRequestId`, e o id de correlação da resposta é outro UUID.
- [ ] Teste automatizado de redact: requisições com `Authorization`, cookie `admin_session`, `x-signature` e corpo com senha, e-mail e telefone, mais uma chamada de `Logger` com objeto contendo os campos sensíveis da lista. A saída capturada não contém nenhum desses valores (regex literais).
- [ ] Teste: `GET /api/health` com 200 não gera linha de log de requisição; com 503 gera.
- [ ] Testes dos jobs (helper ou por job, mais um e2e da conciliação): toda linha de uma rodada traz `job` e o mesmo `runId`, e rodadas diferentes têm `runId` diferentes. Rodada sem trabalho não loga.
- [ ] Teste unitário: sem `SENTRY_DSN`, o init não é chamado. O `beforeSend` recebe um evento com cookies, cabeçalhos, corpo, query, `user` e e-mail na mensagem, e devolve tudo isso removido ou mascarado.
- [ ] Teste: uma exceção não tratada numa rota envia ao Sentry (cliente mockado) um evento com a tag `correlation_id`; um 4xx não envia.
- [ ] Os testes existentes que tocam log (lista no Contexto) seguem verdes sem serem enfraquecidos.
- [ ] `create-admin.ts` não imprime o e-mail inteiro.
- [ ] `npm run format:check && npm run typecheck && npm test && npm run test:e2e` verdes; CI completo verde (incluindo Semgrep, gitleaks e `dependencias`). Se o npm audit acusar algo nos pacotes novos, o PR traz a análise.

## Notas para o revisor

- Segurança: a 2ª revisão é da Faísca e o Pedro lê o diff inteiro. O foco é se algum caminho deixa passar cookie, assinatura, token, e-mail, telefone ou corpo de webhook, no log ou no Sentry.
- Conferir que a rota do webhook nunca usa o `x-request-id` do MP como id de correlação e que a validação da assinatura e a idempotência não mudaram.
- Conferir que o id que chega de fora passa pela regex antes de entrar no log (injeção de log).
- Conferir que nenhum teste de log ou de concorrência foi apagado ou afrouxado.
