# Runbook de deploy

API no Render, loja na Vercel, banco no Supabase (us-east-1). Este documento é o passo a passo do Pedro: tudo o que mexe em painel, conta ou segredo é feito por você, na ordem abaixo. Os agentes só escrevem arquivos de configuração e docs.

> **Nunca cole segredo, URL de conexão ou token neste documento, em commit, em issue ou em chat.** Valores reais só vão direto nos painéis. Os exemplos abaixo são fictícios.

## O que vai para onde

| Peça      | Onde         | Como é configurada                                                         |
| --------- | ------------ | -------------------------------------------------------------------------- |
| API       | Render       | Blueprint `render.yaml` (serviço `otilc-api`, Docker, região `virginia`)   |
| Loja      | Vercel       | Painel (Root Directory `apps/web`, funções em `iad1`, previews desligados) |
| Banco     | Supabase     | Já existe; a API entra pelo **session pooler**                             |
| Pagamento | Mercado Pago | Credenciais de **teste** até o lançamento                                  |
| E-mail    | Resend       | Desligado (`EMAIL_PROVIDER=log`) até o domínio ser verificado (seção 8)    |

Deploy automático: a API publica sozinha depois que o CI da `main` fica verde (`checksPass`); a loja publica a cada merge na `main`. As migrações rodam no **Pre-Deploy Command** do Render, uma vez por deploy, e não mais ao subir o container. Migração com erro cancela o deploy e a versão anterior continua no ar.

## 1. Pré-requisitos (ações do Pedro)

- [ ] Conta no Render com plano pago (o Pre-Deploy Command exige) e o GitHub conectado ao repositório `otilc-store`.
- [ ] Conta na Vercel com o GitHub conectado ao mesmo repositório.
- [ ] Acesso ao projeto Supabase de produção.
- [ ] Conta de desenvolvedor no Mercado Pago, com as credenciais de teste: `MP_ACCESS_TOKEN` e a assinatura secreta do webhook (`MP_WEBHOOK_SECRET`).
- [ ] A PR da spec-016 mergeada na `main` (é ela que traz `render.yaml`, o Dockerfile ajustado e a proteção de configuração).

## 2. Antes do primeiro deploy: conferir a tabela de controle do drizzle (só leitura)

O drizzle guarda quais migrações já rodaram em `drizzle.__drizzle_migrations`. Confira que ela está como esperado antes de deixar o Pre-Deploy mexer no banco.

1. Supabase → projeto de produção → **SQL Editor**.
2. Rode **somente** esta consulta (um `SELECT`; nenhum comando de escrita):

   ```sql
   SELECT id, hash, created_at
   FROM drizzle.__drizzle_migrations
   ORDER BY id;
   ```

3. Resultado esperado: 4 linhas, as migrações `0000` a `0003`, com o `created_at` igual ao `when` de cada entrada de `apps/api/drizzle/meta/_journal.json` e o `hash` igual ao sha256 do SQL correspondente na `main`. As migrações `0004` e `0005` não estão na tabela: o Pre-Deploy do primeiro deploy as aplica.
4. **Se o resultado for outro** (menos de 4 linhas, linhas a mais, `0004`/`0005` já presentes, tabela inexistente): **pare aqui**, não faça o deploy e chame a Bússola. Não tente corrigir a tabela na mão.

## 3. Pegar a connection string do pooler e o certificado do Supabase

Você vai colar estes dois valores no painel do Render (passo 4). Não os salve em arquivo versionado. Única exceção: o `.crt` baixado do certificado fica em disco só até criar o admin (passo 6, “Criar o primeiro admin em produção”); depois apague o arquivo.

- `DATABASE_URL`: Supabase → **Connect** (ou Project Settings → Database) → connection string do **Session pooler** (host `…pooler.supabase.com`, porta `5432`). Preencha a senha do banco no lugar do marcador. O formato é este, com valores fictícios:

  ```
  postgresql://postgres.PROJECT_REF:SENHA_DO_BANCO@aws-0-us-east-1.pooler.supabase.com:5432/postgres
  ```

  Use o session pooler (não a conexão direta nem o transaction pooler): a API usa pool de 10 conexões e o migrator precisa de sessão.

- `DATABASE_CA_CERT`: Supabase → Project Settings → Database → **SSL Configuration** → baixe o **certificado raiz (Root CA)**. Abra o arquivo `.crt` em um editor de texto e copie o conteúdo inteiro, de `-----BEGIN CERTIFICATE-----` até `-----END CERTIFICATE-----`. É um certificado público, mas a API só sobe em produção se ele estiver presente, e a conexão com o banco só é aceita se o certificado do servidor bater com ele.

## 4. Aplicar o Blueprint no Render e acompanhar o primeiro deploy

1. Render → **New** → **Blueprint** → escolha o repositório `otilc-store` e a branch `main`. O Render lê o `render.yaml` da raiz e propõe o serviço **`otilc-api`** (Docker, `apps/api/Dockerfile`, contexto na raiz, região Virginia, 1 instância, health check em `/api/health`).
2. Escolha o plano pago no painel; sem escolha, o Render usa `0.5c-512mb`.
3. Preencha as variáveis marcadas como "sem valor" (`sync: false`) direto no painel:

   | Variável            | O que colocar                                                                                                    |
   | ------------------- | ---------------------------------------------------------------------------------------------------------------- |
   | `DATABASE_URL`      | Connection string do session pooler (passo 3)                                                                    |
   | `DATABASE_CA_CERT`  | Conteúdo PEM do certificado raiz do Supabase (passo 3)                                                           |
   | `WEB_ORIGIN`        | Por ora, `https://placeholder.example.com`: o valor real entra no passo 6. Até lá, o login do admin não funciona |
   | `MP_ACCESS_TOKEN`   | Access token de **teste** do Mercado Pago                                                                        |
   | `MP_WEBHOOK_SECRET` | Assinatura secreta do webhook de teste do Mercado Pago                                                           |

   `NODE_ENV=production` já vem no `render.yaml`. `PORT`, `ORDER_HOLD_MINUTES` e `PAYMENT_RECONCILIATION_INTERVAL_MS` ficam no padrão. A URL do webhook do Mercado Pago não é variável: ela é configurada no painel do Mercado Pago (passo 6, item 2).

4. Acompanhe o primeiro deploy em **Events/Logs**:
   - O Pre-Deploy roda o migrator e aplica `0004` e `0005` (tabelas de pagamento; valor de enum, tabela de alertas e índice). Deve terminar sem erro.
   - Depois a API sobe e o health check `/api/health` passa a responder `200`.
   - Os logs não imprimem valores de variáveis. Se a API recusar subir, a mensagem diz qual variável falta (ex.: `WEB_ORIGIN` https ou `DATABASE_CA_CERT`).
5. Anote a URL pública do serviço (`https://otilc-api….onrender.com`). Teste no navegador: `<URL do Render>/api/health` deve mostrar `{"status":"ok","database":"ok"}`.

## 5. Criar o projeto na Vercel

1. Vercel → **Add New → Project** → importe o repositório `otilc-store`.
2. Configure:
   - **Root Directory**: `apps/web`.
   - **Framework Preset**: Next.js (detectado sozinho).
   - **Production Branch**: `main`, com deploy automático.
   - **Functions Region**: `iad1` (Washington, D.C.), em Settings → Functions.
   - **Previews desligados**: em Settings → Git, desative os deploys de branches/PRs (previews). Um preview apontaria para a API de produção e criaria pedidos reais.
3. **Environment Variables** (ambiente Production):
   - `API_URL` = URL pública do Render (passo 4), sem barra no final.
   - `NEXT_PUBLIC_API_URL` = a mesma URL do Render.
   - **Não** crie `NEXT_PUBLIC_ADMIN_MOCK`. Se existir ligada, o build de produção falha de propósito.
4. **Deploy**. Anote a URL da loja (`https://….vercel.app`).

## 6. Fechar o circuito: `WEB_ORIGIN` e webhook do Mercado Pago

1. Render → `otilc-api` → **Environment** → edite `WEB_ORIGIN` para a URL da Vercel, com https e sem barra final (ex. fictício: `https://loja.example.com`). Salve: o Render reinicia a API. O CORS e a verificação de `Origin` do admin só aceitam essa origem.
2. Painel do Mercado Pago → Suas integrações → sua aplicação → **Webhooks → Configurar notificações**: nas abas **modo de teste** e **modo de produção**, configure a URL `<URL do Render>/api/webhooks/mercadopago` e marque o evento **Order (Mercado Pago)** (a loja usa a API de Orders; notificações de Pagamentos são ignoradas). A API de Orders não leva URL de notificação na order: este painel é o único lugar da URL. A assinatura secreta gerada ali é o `MP_WEBHOOK_SECRET` (se mudar, atualize no Render).
3. As credenciais ficam de teste até você decidir o lançamento; nessa hora é só trocar `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET` (e o webhook) pelas de produção.

O timer de conciliação de Pix roda dentro da API (a cada 5 minutos por padrão), sem configuração extra.

### Criar o primeiro admin em produção

Depois do primeiro deploy (e do passo 6, para conseguir entrar no painel), crie o primeiro usuário do painel com o script que já existe (ADR 0002). Ele roda no seu computador, na raiz do repositório, e fala direto com o banco do Supabase:

1. Num terminal interativo, exporte as variáveis na sessão do shell, **sem criar arquivo `.env` e sem colar valores em nenhum lugar versionado**. O script carrega a configuração de produção inteira, então precisa de todas estas, com os mesmos valores do painel do Render: `NODE_ENV=production`, `DATABASE_URL` (session pooler), `DATABASE_CA_CERT`, `WEB_ORIGIN`, `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET`. Os valores de uma linha (`DATABASE_URL`, `WEB_ORIGIN`, as `MP_*`) você digita sem eco, por exemplo `read -rs DATABASE_URL && export DATABASE_URL`. O `DATABASE_CA_CERT` é PEM de várias linhas, e o `read` lê só uma: use o `.crt` baixado no passo 3, que preserva as quebras de linha, com `export DATABASE_CA_CERT="$(cat CAMINHO/DO/ARQUIVO.crt)"`. No histórico do shell fica só o caminho, não o certificado. Depois apague o arquivo `.crt` baixado.
2. Rode `npm run admin:create -w @otilc/api`. O script pergunta os dados pelo terminal e pede a senha sem eco; não aceita argumentos.
3. Feche o terminal (ou rode `unset` nas variáveis) e entre em `<URL da Vercel>/admin/login` para conferir.

## 7. Smoke test, falhas e rollback

### Rodar o smoke test

No seu computador (precisa de `curl`), na raiz do repositório:

```bash
scripts/smoke.sh <URL_DO_RENDER> <URL_DA_VERCEL>
```

O script só faz `GET`: não cria pedido, não faz login, não envia segredo. Ele confere `GET /api/health` (200), a lista pública de produtos, a home da loja, a página de um produto (o slug vem da lista) e a tela de login do admin. Sai com código diferente de zero na primeira falha, dizendo qual checagem quebrou. A Formiga roda o mesmo script depois de cada merge.

### Se falhar

| Sintoma                                 | O que olhar                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `/api/health` com 503 ou sem resposta   | Render → Logs. Banco inalcançável: confira `DATABASE_URL` (session pooler, senha) e `DATABASE_CA_CERT` (PEM completo).          |
| API não sobe, log pede `WEB_ORIGIN`/CA  | Variável ausente ou fora do formato (`WEB_ORIGIN` precisa de https).                                                            |
| Pre-Deploy falhou                       | Render → Events → log do Pre-Deploy. O deploy é cancelado e a versão anterior segue no ar. Não rode SQL à mão: chame a Bússola. |
| Lista de produtos vazia                 | O banco de produção pode não ter dados ainda; cadastre pelo painel admin e rode de novo.                                        |
| Home/produto da loja com erro           | Vercel → Deployment → Logs. Confira `API_URL` (URL do Render, sem barra final) e se a API está no ar.                           |
| Build da Vercel falhou por `ADMIN_MOCK` | Remova `NEXT_PUBLIC_ADMIN_MOCK` do ambiente Production e faça redeploy.                                                         |
| Login do admin falha no navegador       | `WEB_ORIGIN` deve ser exatamente a URL da loja (https, sem barra final).                                                        |

### Reverter um deploy

- **Render (API):** serviço `otilc-api` → **Events** (ou Deploys) → deploy anterior que estava saudável → **Rollback**. Atenção: o rollback não desfaz migrações já aplicadas no banco. As migrações do projeto são aditivas; mesmo assim, se o problema for de migração, chame a Bússola antes de qualquer outra ação. Para impedir novo deploy automático enquanto investiga, pause o deploy automático do serviço.
- **Vercel (loja):** projeto → **Deployments** → deploy anterior saudável → menu (⋯) → **Promote to Production** (ou **Instant Rollback**).
- Um problema vindo de código: o caminho limpo é um PR de correção ou de revert na `main`; o deploy automático publica o conserto.

## 8. Ligar o e-mail de confirmação (Resend)

A API manda um e-mail de confirmação quando o pedido vira `PAID` (spec-036). Ela sobe em produção com `EMAIL_PROVIDER=log`, fixo no `render.yaml`: nesse modo nada sai para a rede, e o log do Render mostra só o id do pedido e o assunto. O envio real depende de um domínio verificado no Resend, e a OTILC ainda não tem domínio próprio.

Enquanto estiver em `log`, cada pedido pago ganha uma linha `sent` em `email_outbox` sem que nenhum e-mail tenha saído. Esses clientes não recebem a confirmação depois que o envio for ligado: não existe envio retroativo.

Quando tiver o domínio, faça na ordem:

1. Resend → **Domains** → adicione o domínio e crie no DNS os registros que o Resend mostrar (SPF e DKIM). Crie também um registro DMARC para o domínio. Espere o Resend marcar o domínio como verificado.
2. Resend → **API Keys** → crie uma chave com permissão só de envio (**Sending access**), restrita a esse domínio.
3. Render → serviço `otilc-api` → **Environment**: preencha `RESEND_API_KEY` com a chave, `EMAIL_FROM` com o remetente no domínio verificado (ex. fictício: `OTILC <pedidos@loja.example.com>`) e, se quiser reply-to e contato no rodapé, `EMAIL_REPLY_TO` com o e-mail de atendimento. Sem `EMAIL_REPLY_TO`, o e-mail sai sem reply-to, sem a linha de contato e sem a frase "é só responder este e-mail".
4. No mesmo painel, troque `EMAIL_PROVIDER` de `log` para `resend` e salve. O Render reinicia a API. Com `resend` e sem `RESEND_API_KEY` ou `EMAIL_FROM`, a API não sobe e o log diz qual variável falta.
5. Faça um pedido de teste, pague e confira a caixa de entrada. No log do Render aparece `E-mail order_confirmation do pedido <id>: sent`.

Se o e-mail não chegar, o log do Render mostra o status de cada tentativa. Erro temporário do Resend (rede, 429, 5xx) volta para a fila com espera crescente, até 5 tentativas; erro permanente (outro 4xx, como remetente fora do domínio verificado) marca a linha como `failed` na hora. O motivo fica em `email_outbox.last_error`. O pedido continua `PAID` em todos os casos. Ainda não existe reenvio pelo painel.

## 9. Observabilidade: uptime, logs e Sentry

Três coisas, nesta ordem de esforço: um aviso quando a loja ou a API saem do ar, um jeito de achar uma requisição nos logs e o Sentry para os erros. Os logs em JSON e o `runId` dos jobs da API vêm da spec-040. Enquanto ela não estiver no ar, a busca por `x-request-id` abaixo só acha o que a loja já devolve no cabeçalho.

### Monitor de uptime (UptimeRobot, plano grátis)

O Pedro cria a conta e os monitores. A alternativa é o Better Stack, com os mesmos dois monitores.

1. UptimeRobot → **Add New Monitor** → tipo **HTTP(s)**.
2. Primeiro monitor: nome `api`, URL `https://<api>/api/health`, intervalo de 5 minutos. A API responde `200` com `{"status":"ok","database":"ok"}`; qualquer outro status ou falta de resposta vira alerta.
3. Segundo monitor: nome `loja`, URL `https://<loja>/` (a home), intervalo de 5 minutos, esperando `200`.
4. Em **Alert Contacts**, ponha o e-mail do Pedro nos dois.

`<api>` e `<loja>` são os endereços do Render e da Vercel (seções 4 e 5). Não registre credencial nem URL privada nos monitores além dessas duas.

### Achar uma requisição nos logs

Toda resposta da loja e da API traz o cabeçalho `x-request-id`. Se o pedido chega com um id válido (letras, números, `.`, `_` e `-`, até 128 caracteres), o id é mantido. Se não chega ou é inválido, a loja gera um UUID. A loja repassa o mesmo id nas chamadas que faz à API, então uma ação na loja e a chamada correspondente na API compartilham o id.

1. Reproduza o problema com o navegador aberto em **Rede** (DevTools) e copie o `x-request-id` da resposta com erro. Ou peça a quem teve o problema o horário aproximado e procure o id pelo horário.
2. Render → serviço `otilc-api` → **Logs** → busque o id. As linhas da API são JSON, uma por linha, com o id no campo de correlação.
3. Vercel → projeto → **Logs** (ou o deployment) → busque o mesmo id para ver o lado da loja.

Os jobs da API (expiração de reservas, e-mail) escrevem um `runId` por rodada. Busque o `runId` no Render para ver tudo o que aquela rodada fez, do início ao fim.

### Ligar o Sentry

O Sentry só liga quando o DSN existe. Sem ele, a loja e a API não abrem conexão nenhuma com o Sentry.

1. Crie conta no Sentry (ou use um GlitchTip próprio, que aceita o mesmo SDK) e dois projetos: um para a API (Node) e um para a loja (Next.js).
2. Render → serviço `otilc-api` → **Environment**: preencha `SENTRY_DSN` com o DSN do projeto da API.
3. Vercel → projeto → **Settings** → **Environment Variables**: preencha `NEXT_PUBLIC_SENTRY_DSN` com o DSN do projeto da loja, só em Production. A variável é pública por natureza (vai no JS do navegador), mas o valor continua só no painel.
4. Faça um novo deploy da loja: variável `NEXT_PUBLIC_*` entra no build.
5. Para conferir, provoque um erro de teste e veja o evento no Sentry. Ele não deve trazer cookie, cabeçalho, corpo, e-mail nem telefone. Os erros do servidor trazem a tag `correlation_id`; os do navegador vêm sem ela.

O DSN nunca vai para o repositório, para o `.env.example`, para issue ou chat. Os stack traces da loja ficam minificados por enquanto, porque o envio de source maps pede um token no build e ficou fora desta etapa.
