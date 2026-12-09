# Runbook de deploy

API no Render, loja na Vercel, banco no Supabase (us-east-1). Este documento é o passo a passo do Pedro: tudo o que mexe em painel, conta ou segredo é feito por você, na ordem abaixo. Os agentes só escrevem arquivos de configuração e docs.

Para rodar várias lojas num único VPS com Docker e Caddy, veja o [deploy-vps.md](deploy-vps.md).

As seções 1 a 9 são da loja da OTILC. A Loja Demo, com banco, serviços e variáveis próprios, está na seção 10.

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

   Adicione também, em **Environment**, `STORE_BRAND` = `otilc`. Ela é obrigatória e **não** está no `render.yaml`, então o Render não a pede na criação do Blueprint. Sem ela a API não sobe em produção: se o primeiro deploy já tiver rodado sem a variável, salve-a e faça o deploy de novo.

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
   - `STORE_BRAND` = `otilc`, disponível no build e no runtime. É obrigatória: sem ela o `next build` falha.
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

1. Num terminal interativo, exporte as variáveis na sessão do shell, **sem criar arquivo `.env` e sem colar valores em nenhum lugar versionado**. O script carrega a configuração de produção inteira, então precisa de todas estas, com os mesmos valores do painel do Render: `NODE_ENV=production`, `STORE_BRAND=otilc`, `DATABASE_URL` (session pooler), `DATABASE_CA_CERT`, `WEB_ORIGIN`, `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET`. Os valores de uma linha (`DATABASE_URL`, `WEB_ORIGIN`, as `MP_*`) você digita sem eco, por exemplo `read -rs DATABASE_URL && export DATABASE_URL`. O `DATABASE_CA_CERT` é PEM de várias linhas, e o `read` lê só uma: use o `.crt` baixado no passo 3, que preserva as quebras de linha, com `export DATABASE_CA_CERT="$(cat CAMINHO/DO/ARQUIVO.crt)"`. No histórico do shell fica só o caminho, não o certificado. Depois apague o arquivo `.crt` baixado.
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
| API não sobe, log pede `STORE_BRAND`    | Adicione `STORE_BRAND=otilc` no Environment do serviço e faça o deploy de novo.                                                 |
| Build da Vercel pede `STORE_BRAND`      | Crie `STORE_BRAND=otilc` em Environment Variables e faça redeploy.                                                              |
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

## 10. Loja Demo

A Loja Demo (`STORE_BRAND=demo`) é a mesma aplicação com marca e catálogo fictícios, num link público. Ela tem Supabase, serviço no Render e projeto na Vercel próprios. **Nada dela aponta para a OTILC**: nem banco, nem credencial, nem URL. Nenhum nome de serviço, projeto ou subdomínio leva "otilc". Custo zero: Render free, Vercel Hobby e Supabase free, com as URLs padrão (`*.onrender.com` e `*.vercel.app`).

O Hobby da Vercel é para uso pessoal e não comercial. Um portfólio costuma caber nisso, mas se a demo passar a ter uso comercial, reveja o plano.

### 10.1 Variáveis

| Nome                     | Onde                                | Valor                                    |
| ------------------------ | ----------------------------------- | ---------------------------------------- |
| `NODE_ENV`               | Render (`loja-demo-api`)            | `production`, fixo no `render.demo.yaml` |
| `STORE_BRAND`            | Render (`loja-demo-api`)            | `demo`, fixo no `render.demo.yaml`       |
| `EMAIL_PROVIDER`         | Render (`loja-demo-api`)            | `log`, fixo no `render.demo.yaml`        |
| `DATABASE_URL`           | Render (`loja-demo-api`)            | segredo do Pedro                         |
| `DATABASE_CA_CERT`       | Render (`loja-demo-api`)            | segredo do Pedro                         |
| `WEB_ORIGIN`             | Render (`loja-demo-api`)            | segredo do Pedro                         |
| `MP_ACCESS_TOKEN`        | Render (`loja-demo-api`)            | segredo do Pedro                         |
| `MP_WEBHOOK_SECRET`      | Render (`loja-demo-api`)            | segredo do Pedro                         |
| `SENTRY_DSN`             | Render (`loja-demo-api`)            | não criar                                |
| `STORE_BRAND`            | Vercel (loja demo), build e runtime | `demo`                                   |
| `API_URL`                | Vercel (loja demo)                  | URL do `loja-demo-api`, sem barra final  |
| `NEXT_PUBLIC_API_URL`    | Vercel (loja demo)                  | a mesma URL                              |
| `NEXT_PUBLIC_SENTRY_DSN` | Vercel (loja demo)                  | não criar                                |
| `NEXT_PUBLIC_ADMIN_MOCK` | Vercel (loja demo)                  | não criar                                |

Na demo, o Sentry fica desligado e nenhum e-mail sai: com `EMAIL_PROVIDER=log`, a mensagem fica só no log do Render.

### 10.2 Banco: projeto Supabase exclusivo

1. Crie um projeto novo no Supabase só para a demo (a segunda vaga do plano grátis). **Nunca use o banco da OTILC**: o seed apaga pedidos e produtos.
2. Pegue a connection string do **Session pooler** e o certificado raiz desse projeto, como na seção 3. Confira que o projeto aberto é o da demo.

### 10.3 Mercado Pago em sandbox

Em produção a API exige `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET`, e a demo roda como produção. Use só credenciais de teste.

Da homologação de 2026-10-30:

- A API de Orders recusa token `TEST-`. O `MP_ACCESS_TOKEN` é o `APP_USR-` de um **usuário vendedor de teste**.
- O sandbox não entrega webhook.
- Por isso o pedido da demo fica pendente até expirar. Ele não chega a `PAID`, e isso é o esperado.

O `MP_WEBHOOK_SECRET` é a assinatura secreta do webhook da aplicação de teste.

### 10.4 API no Render

1. Render → **New** → **Blueprint** → repositório `otilc-store`, branch `main`, **Blueprint Path** = `render.demo.yaml`. O serviço proposto é o **`loja-demo-api`** (Docker, plano free, região Virginia, health check em `/api/health`). Se aparecer `otilc-api`, o caminho está errado: cancele.
2. Preencha os cinco segredos da tabela. Em `WEB_ORIGIN`, use por ora `https://placeholder.example.com`.
3. Acompanhe os logs. O plano free não tem Pre-Deploy Command ([deploys](https://render.com/docs/deploys#pre-deploy-command), [Docker](https://render.com/docs/docker)), então o `dockerCommand` roda a migração antes da API em todo start: deploy, restart e ao acordar do sono. Não há passo manual de migração no deploy normal. Se a migração falhar, a API não sobe. Num deploy, a versão anterior continua no ar; num restart não há versão anterior servindo, e a demo fica fora até a migração passar.
4. Anote a URL do serviço e confira `<URL da API demo>/api/health`.

A seção 2 não se aplica aqui: o banco é novo e a primeira subida aplica todas as migrações.

### 10.5 Loja na Vercel

1. Vercel → **Add New → Project** → mesmo repositório, num projeto **separado**, com nome sem "otilc".
2. **Root Directory** `apps/web`, Production Branch `main`, Functions Region `iad1` e previews desligados, como na seção 5.
3. Crie as variáveis da Vercel da tabela. `STORE_BRAND=demo` precisa valer no build e no runtime: as páginas pré-renderizadas guardam a marca do build. Sem a variável, o build falha.
4. Faça o deploy e anote a URL da loja.
5. Volte ao Render → `loja-demo-api` → **Environment** e troque `WEB_ORIGIN` pela URL da loja (https, sem barra final).

### 10.6 Seed

> **Atenção: o seed faz `TRUNCATE`.** Ele apaga pedidos, itens, produtos, variações, imagens, categorias e o que depende dessas tabelas no banco apontado, e recria o catálogo da demo. Confira duas vezes que a `DATABASE_URL` é a do projeto da demo.

Rode no seu computador, na raiz do repositório, depois do primeiro deploy (as tabelas precisam existir):

```bash
npm install
npm run build -w @otilc/shared
read -rs DATABASE_URL && export DATABASE_URL            # session pooler da demo, digitado sem eco
export DATABASE_CA_CERT="$(cat CAMINHO/DO/ARQUIVO.crt)" # certificado do projeto da demo
STORE_BRAND=demo SEED_REMOTE_TARGET='postgres.<ref-da-demo>@<host do pooler>' npm run db:seed -w @otilc/api
```

`SEED_REMOTE_TARGET` é `<usuário>@<host>`, exatamente como estão na `DATABASE_URL`, sem senha nem porta. No pooler, o host é da região e pode ser o mesmo em dois projetos; quem aponta o projeto é o usuário, `postgres.<ref>`. **Copie o `<ref>` do painel do projeto da demo, não da variável que você exportou**: assim, se a `DATABASE_URL` for de outro projeto, o seed recusa.

Em banco remoto, o seed só roda com as três condições: `SEED_REMOTE_TARGET` igual ao usuário e ao host da URL, `STORE_BRAND=demo` escrito e `DATABASE_CA_CERT` definido. Ele também recusa URL com `host`, `hostaddr` ou `user` na query, com mais de um host ou com `%` no host. O seed da OTILC não roda em banco remoto.

A saída esperada começa com `Seed concluído (demo)`. Cada variação entra com estoque 20, para várias pessoas testarem ao mesmo tempo.

**Resetar a demo:** rode o mesmo comando de novo. Os pedidos de teste somem e o estoque volta a 20.

### 10.7 Admin

Só o Pedro cria o admin, e nenhuma credencial é publicada. No mesmo terminal do seed, com a `DATABASE_URL` e o `DATABASE_CA_CERT` da demo ainda exportados (e sem `NODE_ENV=production` na sessão):

```bash
npm run admin:create -w @otilc/api
```

Depois feche o terminal (ou rode `unset DATABASE_URL DATABASE_CA_CERT`), apague o `.crt` baixado e entre em `<URL da loja demo>/admin/login`.

### 10.8 Monitor de uptime

No UptimeRobot (seção 9), crie um monitor HTTP(s) para `<URL da API demo>/api/health` a cada 5 minutos. Além de avisar quando a API cai, ele impede o Render free de dormir e o Supabase free de pausar. A loja na Vercel não precisa de monitor.

### 10.9 Smoke em modo demo

```bash
BRAND=demo scripts/smoke.sh <URL_DA_API_DEMO> <URL_DA_LOJA_DEMO>
```

O `/api/health` espera até 120 s, para o Render free ter tempo de acordar. Além das checagens da seção 7, o script falha se "OTILC" (em qualquer caixa) ou "Veja além" aparecer no corpo, no `<title>` ou nos headers de alguma resposta. Rode depois do primeiro deploy e do seed.
