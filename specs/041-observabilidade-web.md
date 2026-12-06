# spec-041 — Observabilidade básica da loja: Sentry, correlação e guia de uptime

- Papel: frontend, docs — ver docs/agents/roles/
- Agente sugerido: Faísca (Claude Code)
- Depende de: nenhuma (o contrato com a API está abaixo e na spec-040)
- Pode rodar em paralelo com: spec-040
- Branch: `spec-041-observabilidade-web`

## Objetivo

Erros da loja (servidor e navegador) chegam ao Sentry sem dado pessoal, e os do servidor levam o id de correlação que também segue nas chamadas à API. Sem `NEXT_PUBLIC_SENTRY_DSN`, o Sentry não inicializa. O `docs/deploy.md` explica como o Pedro cria o monitor de uptime e como achar uma requisição nos logs pelo `x-request-id`.

## Contexto

- O Pedro aceitou as 16 recomendações da nota "Grilling observabilidade básica" (fichário "Fluxo OTILC") em 2026-12-05. A spec-040 (Forja) cobre a API: logs JSON, id de correlação, redact, jobs e Sentry no Nest.
- Métricas, OpenTelemetry e tracing ficam para specs futuras. Nada vai para produção nesta spec.
- Reconhecimento da Formiga em main fada836: a web tem `not-found.tsx`, mas não tem `error.tsx`, `global-error.tsx`, `instrumentation.ts` nem `middleware.ts`. Versões: next 15.5.28, react 19.3.0. As chamadas à API passam por `apps/web/src/lib/` (`api.ts`, `admin-api.ts`). O `apps/web/.env.example` tem `API_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ADMIN_MOCK` e `STORE_BRAND`. O `docs/deploy.md` tem 154 linhas e já fala de Render, Vercel, health, smoke, logs e e-mail.

## Contrato com a spec-040

- A API lê o id de `x-correlation-id` e depois de `x-request-id`, e só aceita valores que casam com `/^[A-Za-z0-9._-]{1,128}$/`. A resposta sempre traz o id em `x-request-id`.
- A loja manda o id em `x-request-id` nas chamadas feitas no servidor. O id gerado pela loja é um `crypto.randomUUID()`.
- Variáveis: `NEXT_PUBLIC_SENTRY_DSN` na web; release de `VERCEL_GIT_COMMIT_SHA`. Na API, `LOG_LEVEL` e `SENTRY_DSN` (spec-040).

## Regras

### Id de correlação na loja

- Um `middleware.ts` novo lê o `x-request-id` da requisição (a mesma regex da API) ou gera um UUID, repassa o id à renderização como cabeçalho de requisição e devolve na resposta em `x-request-id`. O matcher deixa de fora `_next/static`, `_next/image`, imagens e favicon.
- As funções de `apps/web/src/lib/` que chamam a API no servidor sem cache (`cache: 'no-store'`, como o `admin-api.ts`) mandam esse id em `x-request-id`. As chamadas cacheadas do catálogo (`revalidate: 30`) não mandam: no Next 15 o cabeçalho entra na chave do cache e cada visita viraria uma chamada à API, e uma resposta vinda do cache não chega à API, então não há o que correlacionar. Chamadas feitas no navegador não mudam.
- O middleware não pode alterar o comportamento atual de rotas, cookies, redirecionamentos do admin nem o `STORE_BRAND`.

### Sentry

- Dependência nova: `@sentry/nextjs`, com justificativa no PR (alternativa considerada: GlitchTip, que aceita o mesmo SDK).
- Sem `NEXT_PUBLIC_SENTRY_DSN`, nenhum init é chamado, no servidor nem no navegador. Dev, testes, CI e o e2e-web rodam sem rede.
- Servidor: `instrumentation.ts` com `onRequestError`, anexando a tag `correlation_id` lida do cabeçalho da requisição.
- Navegador: init do cliente sem tracing (`tracesSampleRate: 0`), sem Session Replay e sem breadcrumbs com URL completa. Erros do navegador vão sem id de correlação.
- Sem coleta de dado pessoal dos dois lados. O `@sentry/nextjs` 11.23 não tem mais `sendDefaultPii`: a opção é `dataCollection`, cujo padrão coleta tudo, então a loja desliga cada item (usuário, cookies, cabeçalhos, corpos, query string, variáveis de pilha). Um `beforeSend` compartilhado entre servidor e cliente remove cookies, cabeçalhos, corpo, query string e `user`, e mascara e-mail, telefone e tokens em mensagens e `extra`.
- Não usar `withSentryConfig` nem upload de source maps: isso exige um auth token no build. Os stack traces da web ficam minificados por enquanto.
- `error.tsx` e `global-error.tsx` novos, com mensagem curta em pt-BR e um botão de tentar de novo. Eles reportam o erro ao Sentry (quando ligado) e não mostram detalhe técnico. Os textos e as cores seguem a marca ativa, como as outras telas.

### Env e docs

- `apps/web/.env.example` ganha `NEXT_PUBLIC_SENTRY_DSN=` vazio, com comentário dizendo que o DSN real é do Pedro e fica só no painel da Vercel.
- `docs/deploy.md` ganha uma seção de observabilidade:
  - Monitor de uptime no UptimeRobot, plano grátis (alternativa: Better Stack). São dois monitores HTTP(s) a cada 5 minutos: `https://<api>/api/health` esperando 200 e a home da loja esperando 200, com alerta por e-mail para o Pedro. O Pedro cria a conta e os monitores. Só placeholders, sem URL real nem credencial.
  - Onde ficam os logs JSON no Render e como achar uma requisição pelo `x-request-id` (que a loja e a API devolvem), e uma rodada de job pelo `runId`.
  - Como ligar o Sentry: criar os projetos, pôr `SENTRY_DSN` no Render e `NEXT_PUBLIC_SENTRY_DSN` na Vercel. A seção avisa que o DSN nunca vai para o repositório.
- A prosa nova passa pelo humanizer antes do commit.

## Arquivos permitidos

- `apps/web/src/middleware.ts` (novo)
- `apps/web/src/instrumentation.ts` e `apps/web/src/instrumentation-client.ts` (novos), ou o arquivo de init do cliente que a versão do `@sentry/nextjs` pedir, desde que em `apps/web/src/`
- `apps/web/src/app/error.tsx`, `apps/web/src/app/global-error.tsx` e um `error.tsx` por grupo de rota, se o layout do grupo exigir
- `apps/web/src/lib/**` (envio do id e o `beforeSend` compartilhado, com testes)
- `e2e/**` na raiz do repositório (só testes novos), junto dos outros specs do Playwright
- `apps/web/package.json`, `package-lock.json`
- `apps/web/.env.example`
- `docs/deploy.md`
- `specs/041-observabilidade-web.md`

## Fora do escopo

- API (`apps/api/**`), `render.yaml` e `docs/agents/scorecard.md`: são da spec-040.
- `packages/shared/**` e `docs/api/**`.
- `next.config.*` e `withSentryConfig`. Se o `@sentry/nextjs` não funcionar sem mexer no `next.config`, a Faísca para e avisa a Bússola.
- `.github/workflows/**`.
- Tracing, Session Replay, source maps, métricas.
- Criar conta, projeto ou DSN, ou acessar produção.

## Critérios de aceite

- [ ] Teste: o middleware devolve `x-request-id` com o id recebido quando ele passa na regex, e um UUID novo quando falta ou é inválido (quebra de linha, 200 caracteres).
- [ ] Teste: a função de `lib/` que chama a API no servidor sem cache envia `x-request-id` com o id da requisição, e a chamada cacheada do catálogo não envia.
- [ ] Teste unitário do `beforeSend`: um evento com cookies, cabeçalhos, corpo, query, `user` e e-mail ou telefone na mensagem sai sem esses dados.
- [ ] Teste: sem `NEXT_PUBLIC_SENTRY_DSN`, nenhum init do Sentry é chamado.
- [ ] Teste e2e (Playwright): a home responde com `x-request-id`; uma página que estoura erro mostra o `error.tsx` em pt-BR sem detalhe técnico. O e2e-web roda sem DSN e sem tráfego para domínios do Sentry.
- [ ] O e2e de "sem vestígio" da demo (`e2e/marca-demo.spec.ts`) segue verde.
- [ ] `docs/deploy.md` tem a seção de observabilidade com os dois monitores, a busca por `x-request-id` e `runId` e o passo a passo do DSN, sem credencial nem URL real.
- [ ] `npm run format:check && npm run typecheck && npm test && npm run test:e2e:web` verdes; CI completo verde (incluindo Semgrep, gitleaks e `dependencias`). Se o npm audit acusar algo no `@sentry/nextjs`, o PR traz a análise.

## Notas para o revisor

- Conferir que o `beforeSend` roda no servidor e no navegador e que nenhum caminho manda cookie, cabeçalho, corpo ou e-mail ao Sentry.
- Conferir que o middleware não mudou cookies, redirecionamentos do admin nem a marca ativa, e que o matcher não pega asset estático.
- Conferir que, sem DSN, o bundle não faz nenhuma chamada de rede ao Sentry.
