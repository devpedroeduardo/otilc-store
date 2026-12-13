# OTILC Store

[![CI](https://github.com/devpedroeduardo/otilc-store/actions/workflows/ci.yml/badge.svg)](https://github.com/devpedroeduardo/otilc-store/actions/workflows/ci.yml)
![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Drizzle](https://img.shields.io/badge/Drizzle_ORM-C5F74F?style=flat-square&logo=drizzle&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)

Loja completa da OTILC, marca de roupas streetwear. Monorepo com API em NestJS, loja em Next.js e PostgreSQL.

É a segunda etapa do produto. A primeira foi a [vitrine da pré-venda](https://github.com/devpedroeduardo/otilc-landing): um site estático, sem build, que validou a marca e fechava os pedidos pelo WhatsApp. Este projeto veio quando a loja precisou de estoque controlado e pedidos de verdade, e reaproveita a identidade visual e os dados do Drop 00.

> Status: pronto para o primeiro deploy. Catálogo, carrinho, pedidos com reserva de estoque, Pix com conciliação, painel administrativo e e-mail de confirmação já funcionam e passam no CI. Falta subir para produção (veja o [roadmap](#roadmap)).

## Arquitetura

```mermaid
flowchart LR
  subgraph Navegador
    L[Loja Next.js]
  end
  subgraph Servidor
    W[Next.js<br/>Server Components]
    A[API NestJS]
    DB[(PostgreSQL)]
  end
  L -- catálogo --> W
  W -- GET /api/products --> A
  L -- POST /api/orders --> A
  A -- Drizzle ORM --> DB
  S[[packages/shared<br/>schemas Zod e tipos]] -.-> L
  S -.-> A
```

```
apps/
├── api/        # NestJS: catálogo, pedidos, reserva de estoque
│   ├── drizzle/          # migrations SQL versionadas
│   ├── src/db/           # schema, conexão, migrate e seed
│   ├── src/catalog/      # listagem, filtros, detalhe
│   ├── src/orders/       # criação de pedido, reserva e expiração
│   └── test/             # testes de integração com Postgres real
└── web/        # Next.js (App Router): vitrine, produto, carrinho e checkout
packages/
└── shared/     # schemas Zod, tipos e regras puras usadas pela API e pela loja
```

## Destaques técnicos

Estoque que não vende a mesma peça duas vezes. Cada peça seminova tem uma unidade só. A reserva é um `UPDATE` condicional (`stock - reserved >= quantidade`) dentro da transação do pedido. O Postgres trava a linha durante o update, então, entre duas compras simultâneas da última unidade, só uma passa e a outra recebe `409`. Um teste de integração dispara 10 pedidos simultâneos para a mesma peça e confirma que exatamente um é criado.

Regras garantidas no banco, não só no código. Restrições `CHECK` impedem estoque negativo, reserva maior que o estoque, preço zerado e condição fora de 0 a 10. Nem um bug na aplicação consegue gravar esses estados.

**O preço nunca vem do navegador.** O checkout envia só a variação e a quantidade. A validação com Zod descarta qualquer campo extra, e a API calcula o total com os preços do banco. O pedido guarda nome, tamanho e preço do momento da compra.

Reserva com prazo. O pedido segura o estoque por 30 minutos (configurável). Um job a cada minuto devolve ao estoque as unidades de pedidos não pagos. Ele usa `FOR UPDATE SKIP LOCKED`, então várias instâncias da API podem rodar ao mesmo tempo sem processar o mesmo pedido duas vezes.

Pix conferido por três caminhos. O status do pagamento vem só da API do Mercado Pago, pelo webhook assinado, pela consulta da página do pedido e por uma conciliação a cada 5 minutos que pega o que os dois perderam (inclusive estorno e contestação depois de pago). A conciliação reivindica os pagamentos com `FOR UPDATE SKIP LOCKED` antes de chamar o Mercado Pago, então várias instâncias não consultam o mesmo pagamento, e nenhuma chamada externa acontece com trava aberta. O Pix de um pedido expirado é cancelado no Mercado Pago. Consulta que falha espera cada vez mais (backoff até 1 h) e, na 8ª falha seguida, a conciliação para e grava um alerta. Os alertas aparecem num painel do admin, que os marca como resolvidos (`UPDATE` condicional, sem resolve duplo) e retoma a conciliação parada.

Transação tudo ou nada. Se um item do carrinho não tem estoque, nenhum outro é reservado. Os itens são travados sempre na mesma ordem para evitar deadlock.

Validação compartilhada. Os mesmos schemas Zod de `packages/shared` validam a entrada na API e mostram os erros no formulário da loja antes do envio.

Segurança da API: Helmet, CORS restrito à origem da loja, limite de requisições por IP (mais baixo na criação de pedidos), corpo limitado a 20 kB, IDs de pedido em UUID aleatório e variáveis de ambiente validadas na inicialização.

Vitrine com a mesma regra da pré-venda. Peças reservadas e vendidas continuam visíveis, em cinza e no fim da grade, como prova de que as peças saem.

## Como o projeto é feito

O código é escrito por um time de agentes de IA, e eu (Pedro) sou o Product Owner: decido prioridade e escopo, leio o diff, faço o merge e cuido de produção e segredos. Nenhum agente faz merge nem mexe em credencial.

| Papel        | Agente                     | Faz                                                              |
| ------------ | -------------------------- | ---------------------------------------------------------------- |
| Orquestrador | Claude                     | transforma o pedido em spec, distribui o trabalho e consolida    |
| Devs         | Claude Code                | back-end, banco, segurança e infra; front-end e documentação     |
| Revisor      | Codex (OpenAI), só leitura | revisa todo PR; o fornecedor é sempre diferente do autor         |
| CI/CD        | modelo leve                | vigia o CI, faz a triagem de logs e levanta fatos do repositório |

Cada mudança começa como uma spec em [`specs/`](specs), com critérios de aceite, e termina num PR que só entra com o CI verde. As regras que todo agente segue estão no [`AGENTS.md`](AGENTS.md). Papéis, roteamento e o scorecard que decide quem executa e quem revisa cada tipo de tarefa estão em [`docs/agents`](docs/agents).

## Stack

| Camada         | Tecnologias                                               |
| -------------- | --------------------------------------------------------- |
| API            | NestJS 11, TypeScript, Zod, Helmet, @nestjs/throttler     |
| Banco de dados | PostgreSQL 16, Drizzle ORM e migrations SQL (drizzle-kit) |
| Loja           | Next.js 15 (App Router, Server Components), React 19      |
| Monorepo       | npm workspaces e Turborepo                                |
| Testes         | Jest, Supertest, node:test                                |
| Infra          | Docker (multi-stage), Docker Compose, GitHub Actions      |

## Como rodar

Requer Node 22 e Docker (ou um PostgreSQL 16 local).

```bash
npm install
docker compose up -d db                 # sobe o Postgres
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
npm run db:migrate                      # cria as tabelas
npm run db:seed                         # carrega as 17 peças do Drop 00
npm run dev                             # API em :3333 e loja em :3000
```

Para subir tudo em contêineres, só com o Docker:

```bash
docker compose up --build               # banco, migração, API em :3333 e loja em :3000
docker compose run --rm seed            # opcional: carrega as 17 peças do Drop 00
```

O `up` cria as tabelas e não mexe nos dados, mesmo repetido, então a loja começa vazia até você rodar o seed. O seed **apaga todos os dados do banco**, inclusive pedidos, antes de carregar as peças. Se alterou o código ou os dados do seed, rode com `--build`.

### Loja Demo

`STORE_BRAND` escolhe a marca da API e do seed: `otilc` (padrão em dev e nos testes) ou `demo`, uma loja fictícia com 10 produtos genéricos. Com outro valor, nem a API nem o seed sobem.

```bash
STORE_BRAND=demo npm run db:seed                  # troca o catálogo pelo da Loja Demo
STORE_BRAND=demo docker compose up --build        # API e loja em contêiner com a marca demo
STORE_BRAND=demo docker compose run --rm seed     # seed da demo no banco do compose
```

No `npm run dev`, ponha `STORE_BRAND=demo` no `apps/api/.env`. A marca muda o e-mail de confirmação e a descrição do Pix no Mercado Pago.

A loja (`apps/web`) lê o mesmo `STORE_BRAND` no servidor e troca textos, logo, cores, fontes e ícones. Na Loja Demo, nenhuma tela da loja ou do painel cita a OTILC. O olho vivo, a condição da peça e a história da marca também ficam desligados nela. Para subir a loja como demo, ponha a variável no `apps/web/.env.local` (o `.env.example` tem a linha) ou passe na hora:

```bash
STORE_BRAND=demo npm run dev -w @otilc/web
STORE_BRAND=demo npm run build -w @otilc/web   # um build por marca
```

A marca entra no build, então cada marca tem o seu. Use o mesmo valor na API e na loja. O `docker compose` repassa `STORE_BRAND` à loja no build e no runtime, então `STORE_BRAND=demo docker compose up --build` sobe a Loja Demo inteira. Todo `next build`, inclusive o local, e a API em produção exigem `STORE_BRAND`: sem ela, o build da loja falha e a API não sobe. As imagens ficam em `apps/web/public/brands/<marca>/`, e as peças da demo em `apps/web/public/products/demo/`. O E2E da demo roda com `STORE_BRAND=demo npm run test:e2e:web` e confere as telas da loja e do painel contra menções à OTILC.

Nesse modo o Pix fica desligado, como no `npm run dev` sem credenciais. Não rode junto com `npm run dev`, porque os dois usam as mesmas portas.

O seed não cria admin. Para usar o painel, crie um com os contêineres no ar, num terminal interativo:

```bash
docker compose run --rm api node /repo/apps/api/dist/scripts/create-admin.js
```

O script pede e-mail, nome, papel (`OWNER` ou `STAFF`) e senha, que não aparece na tela. Depois, entre em <http://localhost:3000/admin/login> com esse e-mail e essa senha.

Para testar o Pix de ponta a ponta na sua máquina (Mercado Pago sandbox e webhook por túnel), siga o roteiro em [docs/homologacao-local.md](docs/homologacao-local.md).

### Endpoints

| Método | Rota                     | Descrição                                                   |
| ------ | ------------------------ | ----------------------------------------------------------- |
| GET    | `/api/health`            | Situação da API e do banco                                  |
| GET    | `/api/categories`        | Categorias                                                  |
| GET    | `/api/products`          | Catálogo com `categoria`, `ordem`, `pagina` e `porPagina`   |
| GET    | `/api/products/:slug`    | Detalhe com variações e unidades disponíveis                |
| POST   | `/api/shipping/quotes`   | Cota o frete de um carrinho para um CEP                     |
| GET    | `/api/shipping/cep/:cep` | Endereço pelo CEP, para preencher o checkout                |
| POST   | `/api/orders`            | Cria o pedido (com a cotação escolhida) e reserva o estoque |
| GET    | `/api/orders/:id`        | Consulta o pedido                                           |

## Testes

```bash
npm test             # unitários: regras compartilhadas, mapeamento do catálogo, configuração
npm run test:e2e     # integração da API com Postgres real (TEST_DATABASE_URL)
```

Os testes de integração cobrem o catálogo (filtros, ordenação, paginação, 404 e entrada malformada) e os pedidos (preço calculado no servidor, 10 compras simultâneas, rollback de carrinho parcial, variação inexistente e expiração de reserva).

O CI roda a cada push formatação, tipos, testes unitários, testes de integração com um Postgres de serviço e o build da API e da loja. Roda também a suíte E2E no navegador (Playwright, `npm run test:e2e:web`) e um smoke do `docker compose`: sobe as imagens dos Dockerfiles, carrega o seed e confere a API, a home da loja, o login do painel e o rewrite de `/api/admin`.

## Frete

O cliente informa o CEP no carrinho e escolhe a entrega antes de gerar o Pix. As opções são a retirada, a entrega local (para CEPs de uma faixa) e as transportadoras cotadas no Melhor Envio. A API grava cada cotação e o pedido copia preço e prazo dela, então o valor do frete nunca vem do navegador. Contrato completo em [docs/api/frete.md](docs/api/frete.md).

Cada loja liga o que quer pelo `.env` da API. Sem `MELHOR_ENVIO_TOKEN` a loja oferece só as opções locais. Sem `SHIPPING_PICKUP_ADDRESS` não há retirada, e sem `SHIPPING_LOCAL_CEP_RANGES` não há entrega local.

| Variável                                                                         | Para quê                                                                      |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `MELHOR_ENVIO_TOKEN`, `MELHOR_ENVIO_API_URL`, `MELHOR_ENVIO_USER_AGENT`          | Cotação das transportadoras (o User-Agent leva nome da loja e e-mail técnico) |
| `SHIPPING_ORIGIN_CEP`, `SHIPPING_CARRIER_SERVICES`, `SHIPPING_HANDLING_DAYS`     | CEP de onde a loja posta, serviços aceitos e dias de preparo                  |
| `SHIPPING_PICKUP_ADDRESS`, `SHIPPING_PICKUP_DAYS`                                | Retirada grátis num endereço fixo                                             |
| `SHIPPING_LOCAL_CEP_RANGES`, `SHIPPING_LOCAL_PRICE_CENTS`, `SHIPPING_LOCAL_DAYS` | Entrega local por faixa de CEP, com preço e prazo fixos                       |
| `VIACEP_API_URL`                                                                 | Autopreenchimento do endereço pelo CEP                                        |

Peso e medidas ficam no produto (já com a embalagem) e se editam no painel. Os exemplos do `.env.example` são fictícios; o token e os dados reais de cada loja ficam só no `.env` dela.

## Roadmap

- [x] Monorepo, CI e Docker, com o `docker compose` testado no CI
- [x] Catálogo com filtros, ordenação e paginação
- [x] Carrinho e criação de pedido com reserva de estoque à prova de concorrência
- [x] Expiração de pedidos não pagos
- [x] Pagamento por Pix com Mercado Pago, com webhook verificado por assinatura e idempotente, conciliação periódica e tratamento de estorno e contestação
- [x] Painel administrativo: produtos, fotos, estoque por variação e pedidos
- [x] Painel de alertas de pagamento: ver, marcar resolvido e retomar a conciliação
- [x] Login de administrador com cookie httpOnly e permissões por papel
- [x] E-mail de confirmação do pedido pago, com outbox no banco (envio real em produção depois de verificar o domínio no Resend)
- [x] Testes E2E da loja e do painel com Playwright, rodando no CI
- [ ] Deploy: loja na Vercel, API no Render e banco no Supabase ([runbook](docs/deploy.md))
- [ ] Várias lojas no mesmo VPS, com Caddy, um Postgres e um projeto Docker por loja ([runbook](docs/deploy-vps.md))
- [ ] Frete por CEP: cotação no Melhor Envio, retirada e entrega local, com o frete no total do pedido e no Pix ([contrato](docs/api/frete.md))
- [ ] Candidata: pagamento simulado só na Loja Demo, para o pedido chegar a "pago" sem o webhook, que o sandbox do Mercado Pago não entrega

O banco de produção é Supabase (us-east-1), com RLS habilitado em todas as tabelas do `public` e sem policies: a Data API do Supabase (roles `anon` e `authenticated`) não lê nem escreve nada, e a API NestJS, única porta do banco, continua funcionando como antes. Detalhes na [spec-010](specs/010-rls-supabase.md).

## Licença

Código sob licença MIT. Nome, logotipo e fotos são da marca OTILC e não estão incluídos nessa licença.
