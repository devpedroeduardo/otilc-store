# spec-044 — Frete por CEP (cotação, entrega local e frete no total do pedido)

- Papel: backend, banco, frontend, docs — ver docs/agents/roles/
- Agente sugerido: Forja (Claude Code) no back e no contrato; Faísca (Claude Code) na web e nas docs, depois que o contrato do shared estiver commitado
- Depende de: spec-043 (mergeada)
- Pode rodar em paralelo com: nenhuma. Dentro da spec, Forja e Faísca trabalham em paralelo depois do contrato, cada uma na sua fronteira de arquivos (ver "Divisão do trabalho")
- Branch: `spec-044-frete-cep`

## Objetivo

O cliente informa o CEP no carrinho (simulação) e no checkout (obrigatório) e vê as opções de entrega com preço e prazo: transportadoras cotadas no Melhor Envio, retirada e, para CEPs de Sobral, entrega local. A opção escolhida entra no pedido com o endereço de entrega, e a API calcula o total no servidor em centavos (subtotal + frete). O Pix cobra esse total. O produto ganha peso e medidas, editáveis no admin. A spec cobre só cotar e cobrar: etiqueta, rastreio e aviso de envio ficam de fora.

## Contexto

Decisões fechadas no grilling (nota "Grilling frete por CEP", fichário "Fluxo OTILC", 2026-12-10). O Pedro aceitou as 19 recomendações.

Estado atual (reconhecimento da Formiga, main 5eb7c4c):

- Produto sem peso nem medidas (`apps/api/src/db/schema.ts:58-87`); variantes em `:94-114`. Input do admin em `packages/shared/src/admin.ts:66-99`, serviço `apps/api/src/admin-catalog/admin-catalog.service.ts:81-137`, editor `apps/web/src/components/admin/product-editor.tsx:41-127`. Seed em `apps/api/src/db/seed.ts:138-185` e `seed-data/drop-00.json`.
- Pedido sem frete nem endereço: `orders` em `schema.ts:130-148` (CHECK `total_cents > 0` em `:146`), `checkoutSchema` em `packages/shared/src/checkout.ts:10-20`, `OrderDto` em `:33-41`. O total é a soma de `unitPriceCents * quantity` (`apps/api/src/orders/orders.service.ts:83-104`), depois da reserva condicional (`:65-81`).
- O Pix lê `orders.totalCents` (`apps/api/src/payments/pix.service.ts:95-106`) e a conciliação compara o valor pago com `payments.amountCents` (`payment-transition.service.ts:226-236`). Com o frete dentro de `totalCents`, o Pix e a conciliação não mudam.
- Integrações seguem um padrão: `fetch` nativo, timeout de 10 s, env validada com Zod em `apps/api/src/config/env.ts`, módulo que injeta o client ou `null` quando falta credencial (`payments.module.ts:13-22`), e nos testes um provider fake injetado (`PIX_PROVIDER`, `test/pix-setup.ts:100-131`). O provedor de frete e o ViaCEP seguem o mesmo padrão.
- Checkout client em `apps/web/src/components/checkout.tsx` (POST `/api/orders` em `:87-91`); carrinho server em `apps/web/src/app/(loja)/carrinho/page.tsx`.

Decisões:

1. **Provedor: Melhor Envio, só cotação.** Var `MELHOR_ENVIO_TOKEN` (e a URL base em `MELHOR_ENVIO_API_URL`, sandbox no exemplo). O token é segredo do Pedro: no repo só entram os nomes no `.env.example`, sem valor. Sem token, a loja oferece só as opções locais, do jeito que o Pix fica desligado sem credencial. Confira a API de cotação na documentação oficial do Melhor Envio antes de escrever o client; não chute campos.
2. **Endereço de entrega** no pedido, copiado como o `order_items` copia o produto: CEP, rua, número, complemento (opcional), bairro, cidade e UF. Na retirada não se pede endereço.
3. **Autopreenchimento pelo ViaCEP** (grátis, sem token), chamado pela API e não pelo navegador. Se ele falhar ou não achar o CEP, o cliente digita tudo à mão.
4. **Peso e medidas no produto** (não na variante): `weight_grams`, `length_cm`, `width_cm`, `height_cm`, inteiros, já com embalagem, `CHECK > 0`. Migração expand com default de 300 g e 30 × 25 × 4 cm para os produtos que já existem. O admin edita os quatro campos e a seed ganha valores.
5. **Pacote:** a API manda ao provedor a lista de itens (peso, medidas, quantidade, valor) e o Melhor Envio monta os volumes. Valor declarado = subtotal dos produtos.
6. **Origem por loja:** `SHIPPING_ORIGIN_CEP`.
7. **Opções locais, ligadas por env, por loja:**
   - Retirada grátis num endereço fixo (`SHIPPING_PICKUP_ADDRESS`), oferecida para qualquer CEP, com prazo `SHIPPING_PICKUP_DAYS`. O endereço aparece no pedido e no e-mail.
   - Entrega local com preço e prazo fixos (`SHIPPING_LOCAL_PRICE_CENTS`, `SHIPPING_LOCAL_DAYS`), oferecida só quando o CEP cai na faixa `SHIPPING_LOCAL_CEP_RANGES` (uma ou mais faixas `inicio-fim`).
   - Sem a var, a opção não aparece. Os valores reais (CEP de origem, endereço de retirada, preço, prazo e faixa de Sobral) o Pedro preenche no `.env` dele. No `.env.example` e na doc vão só valores de exemplo, claramente fictícios.
8. **Cotação que falha** (timeout de 10 s, 5xx, provedor fora, resposta inválida): a resposta traz as opções locais que valem para o CEP e um aviso de falha do provedor; a tela mostra "Não conseguimos calcular o frete agora. Tente de novo em instantes." com botão para tentar de novo. Não existe tabela de frete fixa de reserva. Pedido sem opção válida não é criado. A falha vai para o log (e para o Sentry, onde existir) com o motivo, sem token nem dado pessoal além do CEP.
9. **Preço do frete nunca vem do navegador.** `POST /api/shipping/quotes` grava a cotação no servidor (tabela `shipping_quotes`: CEP, hash do carrinho, opções com preço e prazo, `expires_at` em 30 min) e devolve `quoteId` + opções. O checkout manda só `quoteId` e o id da opção. Ao criar o pedido, a API confere que a cotação existe, não venceu, é do mesmo CEP e do mesmo carrinho (mesmo hash de variantes e quantidades), e copia preço, serviço e prazo para o pedido. Nenhuma chamada externa dentro da transação de reserva de estoque. Cotação vencida, CEP ou carrinho diferente → 409 com código próprio, e a tela recota.
10. **Campos do pedido:** `subtotal_cents`, `shipping_cents`, `shipping_method` (`pickup` | `local` | `carrier`), nome do serviço e da transportadora, prazo em dias úteis e o endereço. `CHECK total_cents = subtotal_cents + shipping_cents` e `CHECK shipping_cents >= 0`. Pedidos antigos: `subtotal_cents = total_cents`, `shipping_cents = 0`, método nulo (ou valor legado), sem quebrar o CHECK existente. O Pix segue cobrando `total_cents`.
11. **Prazo exibido:** prazo do provedor + `SHIPPING_HANDLING_DAYS` (padrão 2), como "até N dias úteis".
12. **Serviços mostrados:** lista de ids permitidos em `SHIPPING_CARRIER_SERVICES` (padrão: PAC, SEDEX e Jadlog .Package), ordenados por preço; serviço que o provedor devolve com erro para o CEP some da lista.
13. **Onde o CEP é informado:** um componente de frete único. No carrinho, simulação opcional (só mostra as opções). No checkout, CEP obrigatório e escolha da opção antes de gerar o Pix. Página do produto fica de fora.
14. **Onde o frete aparece:** subtotal, frete (serviço e prazo) e total no checkout, na página do pedido, no e-mail de confirmação e no detalhe do admin; endereço de entrega (ou "Retirada") no detalhe do admin. A lista do admin continua mostrando só o total.
15. **Sem frete grátis** nem promoção nesta spec.
16. **Rate limit** no `POST /api/shipping/quotes` e no endpoint de CEP, no mesmo padrão do `orders.controller.ts:21`.

## Divisão do trabalho

1. **Forja primeiro, contrato:** `packages/shared` (schemas Zod e DTOs de cotação, opção, endereço, checkout novo, `OrderDto` com subtotal/frete/endereço, input do produto com peso e medidas) e `docs/api/**`. Commita e avisa a Faísca e a Bússola.
2. **Depois, em paralelo:**
   - Forja: banco, migração, módulo de frete (Melhor Envio, ViaCEP, opções locais), quotes, pedido, admin-catalog, admin-orders, e-mail, seed, env, testes da API.
   - Faísca: componente de frete no carrinho e no checkout, formulário de endereço, página do pedido, editor de produto e detalhe de pedido no admin, `apps/web/src/lib/`, Playwright, README e doc de configuração.

## Arquivos permitidos

- `packages/shared/src/**` (contrato liberado nesta spec: checkout, pedido, admin, catálogo, frete) e os testes do shared
- `apps/api/src/db/schema.ts` e a migração gerada em `apps/api/drizzle/**` (só a nova, via `npm run db:generate -w @otilc/api`)
- `apps/api/src/shipping/**` (novo): módulo, controller, service, clients Melhor Envio e ViaCEP, opções locais, testes
- `apps/api/src/orders/**`, `apps/api/src/admin-catalog/**`, `apps/api/src/admin-orders/**`, `apps/api/src/email/**` (template de confirmação), `apps/api/src/app.module.ts`, `apps/api/src/config/env.ts` e o teste dele
- `apps/api/src/db/seed.ts`, `apps/api/src/db/seed-data/**`
- `apps/api/test/**` (novos testes e setup do provider fake; os testes existentes só podem ganhar casos, nunca perder ou afrouxar)
- `apps/api/.env.example` (nomes das vars novas com valores fictícios; `MELHOR_ENVIO_TOKEN` vazio)
- `apps/web/src/**` (componentes de frete, checkout, carrinho, pedido, admin, `lib/`)
- `e2e/**` e `playwright.config.ts` (só para subir um stub HTTP local do Melhor Envio e do ViaCEP e apontar `MELHOR_ENVIO_API_URL` e `VIACEP_API_URL` para ele)
- `docs/api/**`, `README.md` (Roadmap e uma seção curta de configuração do frete), `docs/deploy-vps.md` e `infra/vps/stores/example.env` (só as vars novas, valores fictícios)
- `docs/agents/scorecard.md`: linha da spec-043, em commit separado
- `infra/vps/loja.compose.yml`: só as vars de frete no `x-api-env`, repassadas do `stores/<slug>.env` sem valor (liberado pela Bússola)
- `apps/api/src/common/zod-validation.pipe.spec.ts`: só fixtures que dependem do `checkoutSchema` e do produto novos, sem asserção alterada (liberado pela Bússola na rodada 1)
- `specs/044-frete-cep.md`

Precisou mexer em `pix.service.ts`, `payment-transition.service.ts`, workflows, Dockerfiles ou outro caminho? Pare e fale com a Bússola.

## Fora do escopo

- Compra de etiqueta, rastreio, aviso de envio, cancelamento de frete no provedor
- Frete grátis, cupom, promoção
- Peso por variante, cálculo de caixa feito por nós
- CEP na página do produto
- Criar conta, token, app ou qualquer configuração no painel do Melhor Envio (é do Pedro); chamada real ao Melhor Envio no CI
- Mudança no Pix e na conciliação

## Critérios de aceite

- [ ] Migração nova: colunas de peso e medidas com default (300, 30, 25, 4) e `CHECK > 0`; `orders` com subtotal, frete, método, serviço, prazo e endereço; `CHECK total = subtotal + frete` e `frete >= 0`; tabela `shipping_quotes`. Pedidos antigos migram com `subtotal = total` e `frete = 0` (teste de integração com pedido criado antes da migração, ou conferência equivalente). Migração compatível com a versão anterior da API (expand).
- [ ] `POST /api/shipping/quotes` com provider fake: devolve `quoteId`, opções ordenadas por preço com prazo somado aos dias de preparo; retirada para qualquer CEP; entrega local só para CEP dentro da faixa; serviços fora de `SHIPPING_CARRIER_SERVICES` ou com erro não aparecem; CEP inválido → 400.
- [ ] Provedor com timeout, 5xx ou resposta inválida: resposta traz só as opções locais válidas e o indicador de falha; o log registra o motivo sem token.
- [ ] Sem `MELHOR_ENVIO_TOKEN`: a API sobe e oferece só as opções locais.
- [ ] Criação de pedido: `quoteId` + opção válidos → pedido com `total = subtotal + frete`, endereço e serviço copiados; cotação vencida, CEP diferente, carrinho diferente ou opção inexistente → 409 (ou 400 para opção malformada) e nenhum estoque reservado. Preço vindo do navegador é ignorado (o schema nem aceita).
- [ ] O Pix de um pedido com frete cobra `total_cents` (subtotal + frete): teste de integração com o fake do Pix conferindo o valor enviado.
- [ ] Endpoint de CEP (ViaCEP via API) com fake: preenche rua, bairro, cidade e UF; falha ou CEP inexistente → resposta que deixa o cliente digitar.
- [ ] Testes de concorrência de estoque e de deadlock checkout × expiração seguem passando sem alteração nas asserções.
- [ ] Admin: criar e editar produto com peso e medidas (validação > 0); detalhe do pedido mostra subtotal, frete, serviço, prazo e endereço (ou "Retirada").
- [ ] E-mail de confirmação e página do pedido mostram subtotal, frete com serviço e prazo, e total.
- [ ] Web: simulação no carrinho; no checkout, CEP obrigatório, autopreenchimento com edição manual, escolha da opção, total atualizado e botão de tentar de novo na falha da cotação. Textos em português.
- [ ] Playwright: compra com transportadora (provider fake), compra com retirada, e falha da cotação mostrando a mensagem e as opções locais.
- [ ] `.env.example`, `infra/vps/stores/example.env` e a doc trazem as vars novas com valores de exemplo fictícios; nenhum token, CEP de origem ou endereço real. gitleaks e Semgrep verdes.
- [ ] `docs/api/**` documenta os endpoints novos e o checkout alterado.
- [ ] Linha da spec-043 no `docs/agents/scorecard.md`, coluna Uso: "fim da 043: sessão 8%, semana 45% (35% no fim da 042) → ~10% da semana, inclui o Maestro no mesmo período".
- [ ] `npm run format:check && npm run typecheck && npm test`, `npm run test:e2e` e `npm run test:e2e:web` verdes. CI inteiro verde.

## Notas para o revisor

- Banco e pagamento: 2ª revisão da Faísca na parte da Forja (e da Forja na parte da Faísca, se a Bússola pedir); o Pedro lê o diff inteiro.
- O preço do frete só pode sair de `shipping_quotes` gravada pela API. Procure qualquer caminho em que valor do navegador chegue a `total_cents`.
- Nenhuma chamada HTTP externa dentro da transação que reserva estoque.
- O hash do carrinho na cotação tem de bater com os itens do pedido (variantes e quantidades), senão alguém cota um carrinho leve e compra um pesado.
- O CHECK de total não pode quebrar pedidos antigos, nem o fluxo de expiração e conciliação.
- Token do Melhor Envio fora de log, erro e resposta; endereço do cliente fora de log.
