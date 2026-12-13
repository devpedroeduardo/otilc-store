# Várias lojas no mesmo VPS

Runbook do Pedro para rodar N lojas (otilc, demo, clientes) num único VPS com Docker. Tudo que mexe em servidor, DNS, GHCR ou segredo é feito por você. Os agentes só escrevem os scripts e este documento.

> **Nunca cole segredo, senha de banco, token ou URL de conexão neste documento, em commit, issue ou chat.** Os exemplos usam `example.com` e valores fictícios.

Os comandos vêm de `infra/vps/` e `scripts/vps/`. Se algum deles divergir deste texto, vale o script.

## Como o VPS é montado

```text
Internet ──80/443──> Caddy ──> loja-<slug>-web  (loja.example.com)
                         └───> loja-<slug>-api  (api.loja.example.com)
                                     │
                              Postgres (um banco e um usuário por loja)
```

- Uma infraestrutura compartilhada (projeto compose `lojas`): Caddy e Postgres, na rede Docker `lojas`. Só o Caddy publica portas (80 e 443). O Postgres não tem porta no host.
- Um projeto compose por loja (`loja-<slug>`): `api` e `web`. `migrate` e `seed` ficam no profile `ferramentas` e só rodam sob demanda.
- Cada loja tem o seu banco e o seu usuário (`loja_<slug>`), com `REVOKE CONNECT ... FROM PUBLIC`: o usuário de uma loja não entra no banco da outra.
- Cada loja lê `infra/vps/stores/<slug>.env`. Esses arquivos (e o `_infra.env`, com a senha do superusuário do Postgres) têm `chmod 600` e ficam fora do git. O repositório só traz `infra/vps/stores/example.env`.
- Nada é buildado no VPS. As imagens saem do `release.yml` para o GHCR e o VPS só baixa.
- O Caddyfile é fixo. O arquivo de cada loja em `infra/vps/caddy/sites/<slug>.caddy` é gerado pelo `loja.sh up` a partir do `.env` dela.

## 1. VPS: tamanho e provedor

Mínimo: **2 vCPU, 4 GB de RAM e 80 GB de disco, em São Paulo** (a latência do checkout pede datacenter no Brasil). Com o build fora do VPS, 3 a 5 lojas cabem em 4 GB. Cada container tem teto de memória e CPU no compose; se o teto de uma loja não bastar, ele aparece no log como OOM e você ajusta o compose.

A tabela de preços e a comparação entre provedores estão na nota "Grilling hospedagem em VPS" (fichário Fluxo OTILC). O preço muda, então não está aqui. Antes de contratar, confira que a região São Paulo está na tela de compra.

Use Ubuntu Server LTS.

## 2. Endurecimento do VPS (checklist do Pedro)

Nenhum script do repositório mexe no sistema do host. Faça à mão, na primeira conexão, e marque aqui.

- [ ] Usuário sem privilégio de root (por exemplo `deploy`), com `sudo`, e no grupo `docker`. Quem está no grupo `docker` equivale a root na máquina: só você entra.
- [ ] SSH só com chave: `PasswordAuthentication no` e `PermitRootLogin no` em `/etc/ssh/sshd_config.d/`. Teste o login com a chave numa segunda sessão antes de fechar a primeira.
- [ ] Firewall liberando só 22, 80 e 443 (por exemplo `ufw default deny incoming`, `ufw allow 22,80,443/tcp`, `ufw allow 443/udp`, `ufw enable`). O Docker escreve as próprias regras e passa por cima do `ufw` para portas publicadas. Por isso nenhum compose pode publicar porta além do Caddy, e o Postgres nunca publica.
- [ ] Atualizações automáticas de segurança (`unattended-upgrades`).
- [ ] `fail2ban` com a jail do `sshd`.
- [ ] Alerta de disco: o do painel do provedor, se houver, ou um cron que avisa quando `/` passa de 80%. Disco cheio derruba o Postgres de todas as lojas ao mesmo tempo, e as imagens antigas acumulam (veja `docker image prune` na seção 8).
- [ ] Docker Engine e o plugin Compose instalados pelo repositório oficial do Docker, não pelo pacote da distribuição.
- [ ] Clone do repositório no VPS (por exemplo em `/opt/otilc-store`), com chave de deploy somente leitura. Os scripts e os compose vêm desse clone.
- [ ] Guarde uma cópia de `infra/vps/stores/*.env` no seu gerenciador de senhas. Eles não estão no git nem no backup (a spec-044 ainda não existe).

## 3. DNS de cada loja

Para cada loja, aponte para o IPv4 do VPS (e o IPv6, se usar):

| Registro | Nome                   | Para quê                           |
| -------- | ---------------------- | ---------------------------------- |
| A        | `loja.example.com`     | a loja                             |
| A        | `www.loja.example.com` | redireciona para a loja (opcional) |
| A        | `api.loja.example.com` | a API                              |

O Caddy pede o certificado do Let's Encrypt na primeira vez que o site entra no ar. Se o DNS ainda não propagou, ou as portas 80 e 443 estão fechadas, o certificado falha e o Caddy tenta de novo depois. Confira com `dig +short loja.example.com` antes do `loja.sh up`.

Nada muda no CORS, no cookie do admin nem em `NEXT_PUBLIC_API_URL`: é o mesmo desenho do Render com Vercel, loja e API em domínios irmãos. A `WEB_ORIGIN` sai sozinha do `LOJA_HOST`.

## 4. Login no GHCR

As imagens são privadas. No VPS:

1. No GitHub, crie um token (classic) com só o escopo `read:packages`. O GHCR não aceita token fine-grained para pacotes.
2. Entre com o token digitado sem eco, sem deixá-lo no histórico:

   ```bash
   read -rs GHCR_TOKEN
   printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u SEU_USUARIO_GITHUB --password-stdin
   unset GHCR_TOKEN
   ```

O Docker guarda a credencial em `~/.docker/config.json` do usuário que rodou o login. Rode os scripts com esse mesmo usuário.

## 5. Publicar as imagens (`release.yml`)

O workflow **Release das imagens do VPS** é manual. No GitHub: Actions → **Release das imagens do VPS** → **Run workflow**, na branch (normalmente a `main`) do commit que você quer publicar.

O campo `lojas` recebe itens `slug:marca:host-da-api`, separados por espaço:

```text
otilc:otilc:api.example.com demo:demo:api.demo.example.com
```

Ele publica, com o SHA do commit como tag:

- `ghcr.io/<dono>/otilc-api:<sha>`: uma só, para todas as lojas;
- `ghcr.io/<dono>/otilc-seed:<sha>`: o seed da demo;
- `ghcr.io/<dono>/otilc-web-<slug>:<sha>`: uma por loja, porque a marca e as URLs da API entram no build.

O resumo da execução lista as imagens e o SHA. Esse SHA é a `<tag>` dos comandos abaixo. Use o mesmo `slug` aqui e no `nova-loja.sh`, e o mesmo `host-da-api` do `LOJA_HOST_API` da loja: a imagem da web carrega esse endereço.

## 6. Primeiro deploy: a infraestrutura

No VPS, na raiz do clone:

```bash
scripts/vps/infra.sh up
```

Na primeira vez ele gera `infra/vps/stores/_infra.env` (senha do superusuário do Postgres, `chmod 600`) e sobe Caddy e Postgres na rede `lojas`. O `init.sql` do Postgres tira de todo mundo o direito de conectar no banco administrativo.

Outros comandos: `infra.sh ps`, `infra.sh logs [serviço]`, `infra.sh reload` (recarrega o Caddyfile) e `infra.sh down` (para tudo e mantém os volumes, ou seja, os bancos e os certificados). Parar a infraestrutura tira **todas** as lojas do ar.

## 7. Loja nova

1. Rode o release (seção 5) com a loja na lista, se a imagem dela ainda não existe.
2. Crie a loja. O script valida o slug (`/^[a-z0-9-]+$/`), cria o banco e o usuário com senha aleatória, aplica o `REVOKE` e grava o `.env` com `chmod 600`. Ele recusa uma loja que já existe e nunca imprime a senha.

   ```bash
   scripts/vps/nova-loja.sh minha-loja \
     STORE_BRAND=otilc \
     LOJA_HOST=loja.example.com \
     LOJA_HOST_API=api.loja.example.com \
     LOJA_HOSTS_REDIRECT=www.loja.example.com \
     LOJA_IMAGEM_API=ghcr.io/DONO/otilc-api \
     LOJA_IMAGEM_WEB=ghcr.io/DONO/otilc-web-minha-loja \
     LOJA_IMAGEM_SEED=ghcr.io/DONO/otilc-seed \
     LOJA_TAG=SHA_DO_RELEASE
   ```

   `DONO` é o dono do repositório no GitHub, em minúsculas.

3. Abra `infra/vps/stores/minha-loja.env` e preencha o que o script deixa de fora: `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET` (da integração do Mercado Pago dessa loja), e, se for ligar, `EMAIL_PROVIDER=resend` com `RESEND_API_KEY` e `EMAIL_FROM`, e o `SENTRY_DSN`. Digite os valores direto no editor do servidor. Com as `MP_*` vazias a API **não sobe** em produção, de propósito.

   Para o frete, preencha também as variáveis `SHIPPING_*` e `MELHOR_ENVIO_*` do modelo (`infra/vps/stores/example.env`; contrato em [api/frete.md](api/frete.md)). Sem `MELHOR_ENVIO_TOKEN` a loja funciona só com retirada e entrega local. Com o token, a API exige `MELHOR_ENVIO_API_URL` (com `https`, sem padrão), `SHIPPING_ORIGIN_CEP` e `MELHOR_ENVIO_USER_AGENT` (nome da loja e e-mail de contato técnico). Use `https://sandbox.melhorenvio.com.br` até validar a cotação e troque por `https://melhorenvio.com.br` com o token de produção. O token é do dono da loja: digite direto no servidor. Retirada e entrega local só aparecem se `SHIPPING_PICKUP_ADDRESS` e `SHIPPING_LOCAL_CEP_RANGES` (com preço e prazo) estiverem preenchidos; no modelo elas vêm comentadas, então a loja nova sobe sem as duas.

4. Suba:

   ```bash
   scripts/vps/loja.sh minha-loja up
   ```

   Ele migra o banco, sobe `api` e `web`, espera os dois ficarem saudáveis, gera o site no Caddy e recarrega. O certificado sai na primeira visita.

5. Cadastre a URL do webhook no painel do Mercado Pago, como na [seção 6 do deploy.md](deploy.md): `https://api.loja.example.com/api/webhooks/mercadopago`, com o evento **Order (Mercado Pago)**. A assinatura secreta de lá é o `MP_WEBHOOK_SECRET`.
6. Crie o admin (seção 10) e rode o smoke do seu computador:

   ```bash
   scripts/smoke.sh https://api.loja.example.com https://loja.example.com
   BRAND=demo scripts/smoke.sh https://api.demo.example.com https://demo.example.com   # só na demo
   ```

Comandos do dia a dia, sempre com o slug: `loja.sh <slug> ps`, `loja.sh <slug> logs [api|web]`, `loja.sh <slug> down` (para a loja e tira o site do Caddy; o banco fica).

## 8. Atualizar uma loja

1. Rode o release (seção 5) e anote o SHA.
2. No VPS, atualize o clone (`git pull`), para que o compose e os scripts sejam da versão que você vai subir.
3. Atualize a loja:

   ```bash
   scripts/vps/loja.sh minha-loja update SHA_DO_RELEASE
   ```

O que o script faz, nesta ordem: baixa as imagens da tag, roda `migrate` e só depois troca `api` e `web`. A loja atualizada fica fora do ar alguns segundos. As outras não sentem, porque cada uma é um projeto compose separado.

Se a migração falhar, o script para com erro, nada é trocado e a loja continua na versão anterior. Se `api` ou `web` não ficarem saudáveis depois da troca, ele avisa e o `LOJA_TAG` do `.env` não muda: volte com o rollback abaixo.

Com a tag nova no ar, o script grava a anterior em `LOJA_TAG_ANTERIOR` no `.env`.

De vez em quando, libere disco com `docker image prune -a --filter "until=720h"`. Ele só apaga imagens sem container, e guarda as do último mês para o rollback.

### Rollback

Rollback é um `update` para a tag anterior:

```bash
grep '^LOJA_TAG_ANTERIOR=' infra/vps/stores/minha-loja.env
scripts/vps/loja.sh minha-loja update TAG_ANTERIOR
```

Depois do rollback, `LOJA_TAG_ANTERIOR` passa a ser a tag problemática. Anote a boa antes, se for precisar dela de novo.

O rollback troca só as imagens. O banco continua com a migração já aplicada. Por isso vale a regra abaixo.

### Regra de migração: expand/contract

A migração roda **antes** de a API nova subir, e o rollback volta a API antiga sobre o banco novo. Então toda migração tem de funcionar com a versão anterior da API ainda rodando. Na prática:

- Adicionar coluna: nullable ou com `DEFAULT`. A API antiga ignora a coluna.
- Nunca renomear ou apagar coluna, tabela ou constraint de que a versão atual ainda depende. Em vez disso, em duas releases: na primeira, crie o novo e leia/escreva nos dois; na segunda, quando nenhuma versão em uso depende do antigo, apague.
- `NOT NULL` em coluna existente só depois de a API gravar a coluna em todo caminho e de os dados antigos terem sido preenchidos.
- Migração destrutiva (`DROP`, `TRUNCATE`, mudança de tipo com perda) nunca sai junto com o código que deixa de precisar dela.
- Migração já mergeada nunca é editada: corrija com uma migração nova.

Quem escreve ou revisa a migração confere isso no PR. O script não tem como saber.

## 9. Seed e admin por loja

### Seed (só na demo)

O seed **apaga** catálogo e pedidos e recria o catálogo da Loja Demo. No VPS ele só roda com `STORE_BRAND=demo`; para a otilc e as lojas de clientes o `loja.sh` recusa.

```bash
scripts/vps/loja.sh demo seed
```

O script pede que você digite o alvo, `loja_demo@postgres` (usuário do banco e host na rede Docker, sem senha), para confirmar. Digitar outro texto, ou rodar contra outra loja, faz o seed recusar. Para resetar a demo, rode de novo.

### Admin

```bash
scripts/vps/loja.sh minha-loja admin
```

É interativo: pergunta e-mail, nome e papel (`OWNER` ou `STAFF`) e pede a senha sem eco. Rode num terminal de verdade (SSH com tty), uma loja por vez. Nenhuma credencial vai para o repositório.

## 10. Monitoramento

- UptimeRobot, dois monitores por loja (plano grátis, 5 minutos, alerta para o seu e-mail): `https://api.loja.example.com/api/health` e a home `https://loja.example.com/`. Os passos estão na [seção 9 do deploy.md](deploy.md). Crie também um monitor para cada domínio extra que importe.
- Logs: `scripts/vps/loja.sh <slug> logs api` (ou `web`). Os containers rotacionam o log (`max-size 10m`, 3 arquivos). Para achar uma requisição, procure o `x-request-id` nesses logs, como na seção 9 do deploy.md.
- Sentry (opcional): preencha `SENTRY_DSN` no `.env` da loja e rode `loja.sh <slug> up` para a API reportar erros. O Sentry da loja web é outra variável (`NEXT_PUBLIC_SENTRY_DSN`) que entra no build, e o `release.yml` não a repassa. Ele fica de fora até alguém alterar o workflow.
- Recursos do VPS: `docker stats --no-stream` mostra consumo por container contra o teto. Memória perto do limite durante dias é sinal para subir o teto ou mudar de plano.

## 11. Backup

Em breve (spec-044). Backup cifrado do Postgres de cada loja fora do VPS, com restore testado, retenção e alerta de falha. O `loja.sh update` já tem um gancho comentado, antes da migração, onde o backup daquela loja vai entrar.

Até a spec-044 mergear, **o banco do VPS não tem cópia fora dele**. Decida com isso em mente se já pode receber pedidos reais.

## 12. Migrar uma loja do Render/Supabase para o VPS

Para o caso de a loja ter entrado no ar no Render, Vercel e Supabase (runbook em [deploy.md](deploy.md)) antes do VPS. O caminho é `pg_dump` do Supabase e `pg_restore` no banco da loja no VPS. A API fica fora do ar durante a janela, então escolha um horário de pouco movimento.

Antes da janela:

- [ ] Faça as seções 1 a 6 (VPS, DNS, GHCR, release, infraestrutura). Baixe o TTL dos registros DNS da loja para 5 minutos, um dia antes.
- [ ] Crie a loja com `nova-loja.sh` e preencha o `.env` (seção 7, passos 1 a 3), com as mesmas `MP_*` do Render. Ainda não rode `loja.sh up`. O banco precisa estar vazio quando o restore rodar.
- [ ] Use o `pg_dump` 17, a mesma versão do Postgres do VPS (`postgres:17-alpine`). O `pg_restore` 17 lê dumps de 15, 16 e 17, e um `pg_dump` mais novo que o `pg_restore` gera um arquivo que ele recusa. O comando abaixo já roda o `pg_dump` 17 por Docker, então você só precisa do Docker no seu computador.

Na janela:

1. Pare as escritas na origem. No Render, suspenda o serviço `otilc-api` (a loja na Vercel passa a mostrar erro na API, e é o esperado). Sem isso, pedidos novos ficam de fora do dump.
2. Faça o dump direto para o VPS, sem arquivo em disco. Digite a connection string do **session pooler** (a mesma do `DATABASE_URL` do Render) sem eco, e passe o dump pelo SSH:

   ```bash
   read -rs SUPABASE_URL
   export SUPABASE_URL
   docker run --rm -i -e SUPABASE_URL postgres:17-alpine sh -c \
     'pg_dump --format=custom --no-owner --no-privileges -n public -n drizzle --dbname="$SUPABASE_URL"' \
     | ssh deploy@VPS 'docker compose -p lojas exec -T postgres \
         pg_restore -U postgres -d loja_minha_loja --no-owner --role=loja_minha_loja \
           --clean --if-exists --exit-on-error'
   unset SUPABASE_URL
   ```

   - `-n public -n drizzle` leva só o schema da loja e a tabela de controle das migrações, sem os schemas internos do Supabase. Troque `minha_loja` pelo slug com `_` no lugar de `-` (o nome do banco e do usuário).
   - O `-e SUPABASE_URL` só com o nome passa a variável sem pôr a URL na linha de comando.
   - `--clean --if-exists` troca o schema `public` que já existe no banco novo. O dump traz `CREATE SCHEMA public`, que sem isso falha e, com `--exit-on-error`, aborta o restore. É seguro porque o banco acabou de sair do `nova-loja.sh` e está vazio.
   - `--role` faz as tabelas pertencerem ao usuário da loja. `--no-owner` e `--no-privileges` tiram os donos e os `GRANT` do Supabase (`anon`, `authenticated`) que não existem aqui.
   - O RLS que o Supabase habilitou continua ligado e sem policies. O dono das tabelas, que é o usuário da loja, não é barrado por ele.
   - Qualquer erro do restore interrompe tudo (`--exit-on-error`). Não siga adiante com um restore pela metade: o `--clean` deixa repetir o mesmo comando sobre o banco. Se o erro persistir, apague o banco e o usuário da loja pelo `psql` do container, recrie com o `nova-loja.sh` e refaça.

3. Confira os dados no VPS:

   ```bash
   docker compose -p lojas exec postgres psql -U postgres -d loja_minha_loja -c \
     "SELECT (SELECT count(*) FROM drizzle.__drizzle_migrations) AS migracoes,
             (SELECT count(*) FROM products) AS produtos,
             (SELECT count(*) FROM orders) AS pedidos,
             (SELECT count(*) FROM admin_users) AS admins;"
   ```

   Compare com o mesmo `SELECT` no SQL Editor do Supabase. Os quatro números têm de bater. Se `migracoes` vier diferente do esperado, pare e chame a Bússola, como na seção 2 do deploy.md.

4. Suba a loja: `scripts/vps/loja.sh minha-loja up`. O `migrate` vê a tabela de controle restaurada e aplica só o que faltar.
5. Troque o DNS da loja e da API para o IP do VPS. Quando propagar, o Caddy emite o certificado. Rode o smoke (seção 7, passo 6).
6. Mercado Pago: troque a URL do webhook (modo teste e produção) para a API nova, como na seção 6 do deploy.md. O admin já veio no dump, então não precisa criar de novo, mas entre e confira.
7. Tire o domínio do projeto na Vercel.

Não apague nada na origem na hora. Deixe o serviço do Render suspenso e o projeto do Supabase intacto por alguns dias: se o VPS der problema, reapontar o DNS e retomar o Render é o caminho de volta (pedidos feitos no VPS nesse intervalo não voltam sozinhos). Passados os dias, apague o projeto do Supabase e o serviço do Render por você, nos painéis.

## 13. Quando algo falha

| Sintoma                                                                | O que olhar                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loja.sh` reclama de `chmod 600` ou de `LOJA_SLUG`                     | O arquivo `stores/<slug>.env` foi mexido. Volte a permissão (`chmod 600`) e confira o `LOJA_SLUG`.                                                                                                                |
| `up` espera e falha na `api`                                           | `loja.sh <slug> logs api`. Em produção a API recusa subir com `MP_*` vazias ou `DATABASE_URL` errada.                                                                                                             |
| Site abre com aviso de certificado                                     | DNS ainda não aponta para o VPS, ou 80/443 fechadas. `infra.sh logs caddy` mostra o erro do Let's Encrypt.                                                                                                        |
| `update` terminou com erro de migração                                 | A loja segue na versão anterior. Leia a saída da migração, corrija com uma migração nova e rode o release de novo.                                                                                                |
| `docker pull` negado                                                   | O login no GHCR (seção 4) venceu ou o token perdeu o escopo `read:packages`.                                                                                                                                      |
| `update` terminou com `api` ou `web` não saudáveis                     | Os containers já estão na tag nova, mas o `.env` ainda tem a antiga. Rode `loja.sh <slug> update <tag anterior>` para voltar.                                                                                     |
| `nova-loja.sh` diz que o usuário ou o banco já existe, e não há `.env` | Sobra de uma criação que falhou no meio. Apague com `docker compose -p lojas exec postgres psql -U postgres -c 'DROP DATABASE IF EXISTS loja_<slug>'` e depois `DROP ROLE IF EXISTS loja_<slug>`, e rode de novo. |
| Uma loja lenta derruba as outras                                       | `docker stats`: sinal de teto de memória ou disco cheio (`df -h`). Veja a seção 2 e a seção 10.                                                                                                                   |

## Provar localmente

`scripts/vps/test-local.sh` sobe a infraestrutura e duas lojas (otilc e demo) numa máquina com Docker, com `tls internal`, e confere isolamento entre bancos, portas, limites de recurso, o `update` sem derrubar a vizinha e a migração que falha. Rode antes de mexer nos scripts. Ele recusa rodar num host onde a rede `lojas` já existe, como o VPS.
