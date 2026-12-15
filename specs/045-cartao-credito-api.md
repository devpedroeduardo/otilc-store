# spec-045 — Cartão de crédito pelo Mercado Pago (contrato, banco e API)

- Papel: backend, banco, segurança, pagamento — ver docs/agents/roles/
- Agente sugerido: Forja (Claude Code)
- Depende de: spec-044 (mergeada)
- Pode rodar em paralelo com: nenhuma. A spec-046 (página de pagamento com o Card Payment Brick, Faísca) começa quando o contrato desta spec estiver no `main`
- Branch: `spec-045-cartao-credito`

## Objetivo

A API cobra um pedido no cartão de crédito, à vista ou parcelado, a partir de um token gerado no navegador pelo Card Payment Brick do Mercado Pago. O número do cartão, a validade e o CVV nunca chegam à nossa API. A cobrança no cartão usa a mesma API de Orders do Pix e passa pelo mesmo webhook assinado, pela mesma idempotência e pela mesma conciliação. Recusa, pagamento em análise, aprovação depois do prazo, estorno e chargeback têm comportamento definido e testado. A tela fica para a spec-046.

## Contexto

Decisões fechadas no grilling (nota "Grilling cartão de crédito", fichário "Fluxo OTILC", 2026-12-12). O Pedro aceitou as 17 recomendações.

Estado atual (reconhecimento da Formiga, main 257cafd):

- Pix: `apps/api/src/payments/pix.service.ts:32`, chave de idempotência `otilc-pix-<orderId>-<tentativa>` (`:147-152`). Client próprio com `fetch`, sem SDK: `POST https://api.mercadopago.com/v1/orders` (`mercadopago.client.ts:90,282-289`), `X-Idempotency-Key`, timeout de 10 s, sem retry (`:249-251`).
- Credenciais: `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET` (`apps/api/src/config/env.ts:71-74`, `.env.example:22-31`), obrigatórias em produção (`:217-220`). Não há public key na API. Não há flag de sandbox: a URL é a de produção e o teste usa o `APP_USR` de um vendedor de teste (`specs/022:16`).
- Webhook: `POST /api/webhooks/mercadopago`; HMAC-SHA256 do manifest com `timingSafeEqual` e janela de 5 min (`webhook-signature.ts:23-56`); só `type=order`; busca `GET /v1/orders/{id}`. Mapa de status em `mercadopago.client.ts:105-127`. Idempotência por `x-request-id` UNIQUE em `payment_notifications` (`schema.ts:335-339`), gravado na mesma transação (`payment-transition.service.ts:108-110,335-345`).
- Conciliação: `setInterval`, padrão 5 min, até 50 por rodada, PENDING de 2 min a 24 h, APPROVED com menos de 7 dias a cada 6 h, backoff e teto de 8 falhas (`reconciliation:78-233`).
- Banco: `payments` com provider fixo, `provider_payment_id` UNIQUE, `amount_cents`, `qr`, `expires_at`, sem coluna de método, parcelas ou bandeira; UNIQUE parcial de uma cobrança PENDING por pedido (`schema.ts:291-327`).
- Shared: `PixChargeDto` sem método nem parcelas (`packages/shared/src/payments.ts:20-34`); `checkoutSchema` sem método de pagamento (`checkout.ts:11-24`).
- Reserva: `ORDER_HOLD_MINUTES` padrão 30; o job de expiração (60 s) devolve o estoque e cancela o Pix PENDING (`order-expiration:8-38`). Aprovação depois do prazo vira `PAID_AFTER_EXPIRY` e não paga o pedido (`payment-transition.service.ts:237-255`).
- Estorno e chargeback hoje: `refunded` leva a cobrança a REFUNDED; `charged_back` ou estorno parcial deixam a cobrança APPROVED com o alerta `PAYMENT_REVERSED`; pedido e estoque não mudam; a devolução ao cliente é manual no painel do MP (`docs/api/pagamentos.md:218`). O admin não marca PAID com cobrança REFUNDED ou alerta `PAYMENT_REVERSED` (`admin-orders.service.ts:106-113`).
- Testes: `test/pix-setup.ts` (`setupPixTestApp`, `mockMercadoPago`), `payments.e2e-spec.ts`, `payment-reconciliation.e2e-spec.ts`, `admin-alerts.e2e-spec.ts`, `admin-orders.e2e-spec.ts`, unitários do client, da assinatura, da expiração e do backoff. O MP real nunca é chamado.

Decisões:

1. **Só cartão de crédito**, à vista e parcelado. Débito, cartão salvo, saldo ou conta Mercado Pago e boleto ficam de fora.
2. **Juros do parcelamento por conta do cliente.** A API cobra `orders.total_cents`; os juros, quando houver, o MP soma à parcela. Máximo de parcelas em `MP_MAX_INSTALLMENTS` (padrão 12, faixa 1 a 12). Parcelamento sem juros é configuração do painel do MP, que é do Pedro, e não muda código.
3. **Preço igual no Pix e no cartão.** A loja absorve a taxa do cartão; sem desconto no Pix nesta spec. Quem paga a taxa segue a combinar com o José Clito, fora do código.
4. **Mesma API de Orders** (`/v1/orders`), com o meio de pagamento de cartão (token, bandeira, emissor, parcelas). Webhook (`type=order`), assinatura, idempotência por `x-request-id`, mapa de status e conciliação são reaproveitados. **Antes de escrever o client, confira no Context7 ou na documentação oficial do Mercado Pago** os campos da Orders API para cartão, o 3DS, o retorno síncrono e o `status_detail` de recusa. Não chute campos. Se a Orders API não servir para cartão no nosso modo de integração, pare e fale com a Bússola.
5. **A escolha acontece na página do pedido**, depois do `POST /api/orders`. O checkout e o `checkoutSchema` não mudam. Do lado da API, o Pix continua nascendo só no `POST /api/orders/:id/pix`; a spec-046 tira a criação automática ao montar a página.
6. **Tentativas e troca de método.** `POST /api/orders/:id/card` cancela antes, no MP, um Pix PENDING do mesmo pedido (fora da transação de estoque) e só então cria a cobrança no cartão. Cartão recusado libera nova tentativa, com outro cartão ou com Pix, até a reserva expirar. Limite de 5 tentativas de cartão por pedido, em constante; a sexta responde 409 com código próprio e o Pix continua disponível. O limite vale sob concorrência (duas requisições ao mesmo tempo não passam de 5). Cobrança no cartão PENDING (em análise) bloqueia nova cobrança, de cartão ou Pix, como hoje a UNIQUE parcial já faz.
7. **Dados guardados em `payments`:** `method` (`pix` | `credit_card`, CHECK, pagamentos antigos = `pix`), `installments` (inteiro, CHECK 1 a 12, nulo no Pix), `card_brand` e `card_last_four` (CHECK de 4 dígitos), estes dois só para cartão. `qr` passa a ser exigido só quando `method = 'pix'` (CHECK). Nada além disso: nem número, validade, nome do titular, CPF ou CVV. Migração nova gerada pelo Drizzle, compatível com a API anterior (expand); nenhuma migração antiga editada. Chave de idempotência do cartão: ver a decisão 22.
8. **Em análise e 3DS.** `action_required` e `processing` ficam PENDING; quem decide é o webhook ou a conciliação. O retorno síncrono do `POST /v1/orders` passa pela mesma transição do webhook (mesma função, idempotente), para que o cartão aprovado na hora já pague o pedido sem esperar o webhook. Nenhuma decisão de aprovação vem do navegador. Se o MP exigir 3DS, a resposta da API traz o que o Brick precisa para o desafio (conferir na doc).
9. **Aprovação depois do prazo:** mesma regra do Pix, `PAID_AFTER_EXPIRY`, pedido não pago, alerta no admin, estorno manual no painel do MP. Nenhuma chamada de refund pela API.
10. **Recusa:** a API mapeia o `status_detail` para um código curto do contrato (ex.: `INSUFFICIENT_FUNDS`, `INVALID_DATA`, `REJECTED_BY_BANK`, `TRY_OTHER_CARD`), e a spec-046 mostra o texto em português. O código cru do MP não vai para a resposta; o log guarda só o `status_detail`.
11. **Estorno:** só pelo painel do MP. O webhook leva a cobrança no cartão a REFUNDED; o pedido não muda de status; o admin vê o alerta, como no Pix.
12. **Chargeback:** `charged_back` segue o mapa atual (cobrança APPROVED, alerta `PAYMENT_REVERSED`, pedido e estoque intactos). A contestação é do Pedro no painel do MP.
13. **Public key:** fica na web, em `MP_PUBLIC_KEY` lida em runtime no servidor (spec-046). A API não precisa dela. O `.env.example` da API não ganha a public key.
14. **CSP** fica fora (hoje não existe nenhuma); vira spec própria.
15. **Device ID antifraude:** confira no Context7 se o Brick já envia o device ID. Se o MP pedir que o backend repasse o header ou o campo, a API aceita esse valor validado com Zod e o repassa, sem guardar.
16. **Dados do pagador:** o e-mail do pagador sai do pedido, não do navegador. Documento (CPF) e emissor vêm do Brick, validados com Zod, repassados ao MP e nunca gravados nem logados. Valor vindo do navegador é ignorado (o schema nem aceita): a API cobra `orders.total_cents`.

Ajustes depois da conferência da documentação do Mercado Pago (Bússola, 2026-12-12):

17. **Sem emissor no corpo.** A documentação de migração do Mercado Pago diz que a API de Orders não tem `issuer_id`, e campo não suportado responde `400 unsupported_properties`. O corpo de `POST /card` não pede o emissor; o documento do pagador continua como na decisão 16.
18. **`payments.decline_code`**, com CHECK nos 7 códigos de recusa do contrato, para `GET /payment` e o painel mostrarem uma recusa que chegou pelo webhook ou pela conciliação. Continua proibido guardar qualquer dado do cartão além da bandeira e dos últimos 4 dígitos.
19. **3DS desligado.** Na API de Orders o 3DS só acontece quando a loja pede (`config.online.transaction_security`), e a loja não pede. O contrato traz `challengeUrl` nulo; se o Mercado Pago ainda assim devolver `action_required/pending_challenge`, a cobrança fica `PENDING`, com teste no fake.
20. **Valor pago no cartão.** Só com `method = 'credit_card'`, o `total_paid_amount` pode passar do total (juros do cliente), nunca ficar abaixo. O valor enviado ao Mercado Pago é exatamente `orders.total_cents`. No Pix a regra atual (valor pago igual ao total) não muda. Testes dos dois lados.
21. **`AdminOrderDetailDto.payments` opcional no tipo**, para não mexer nos dados de teste da web nesta spec. A API sempre manda o campo, e a spec-046 o torna obrigatório.

3ª rodada de correção, aprovada pelo Pedro em 2026-12-15 (desenho aprovado pela Bússola na mesma data). As corridas estão na nota "Corridas spec-045":

22. **Uma chave e uma referência por cobrança no cartão.** `X-Idempotency-Key: otilc-card-<id da cobrança>`, no lugar da chave por pedido e tentativa da decisão 7. Cada tentativa traz um token novo, e o Mercado Pago responde `409 idempotency_key_already_used` à mesma chave com outro corpo. A `external_reference` do cartão passa a ser `card-<id da cobrança>` (41 caracteres; o limite é 64, com letras, números, hífen e sublinhado), para a order achada apontar para uma cobrança só. A do Pix continua sendo o id do pedido.
23. **A cobrança no cartão é gravada antes da chamada ao Mercado Pago**, `PENDING` e sem id de order. Com falha incerta, o `POST /card` responde `201` `PENDING` em vez de `503`: é o "em análise" da decisão 8, e bloqueia Pix e cartão. `400`, `401`, `403` e `429` provam que não houve order e continuam em `503`; todo outro código é incerto. A cobrança é recuperada pela busca por referência (`GET /payment`, conciliação, painel, expiração) ou pelo webhook.
24. **2 minutos** até liberar uma tentativa que o Mercado Pago diz não ter, em constante. É escolha nossa e depende do teste no sandbox, porque a documentação não diz em quanto tempo uma order nova aparece na busca. Depois disso a conciliação ainda a busca por 24 h, atrás das cobranças normais. Uma order que apareça paga o pedido ou gera alerta. Só a tentativa que teve order conta nas 5.
25. **Marcador no lugar do id, sem mudar o banco:** `payments.provider_payment_id = 'SEM-ORDER-<id da cobrança>'` até a loja conhecer a order, montado e reconhecido só em `card-attempt.ts`. Alternativa descartada: coluna anulável, que pedia a migração 0011 e mudava `admin-alerts`, o `AlertDto` e a web, fora do escopo.
26. **O pedido é relido, travado, depois do cancelamento do Pix e antes de cobrar o cartão.** `no_charge` do cancelamento não basta, porque também aparece quando o Pix acabou de ser pago. E o pedido que a cobrança pagou responde `201`, mesmo que o prazo tenha passado entre a aprovação e a gravação.

## Contrato (commit próprio, primeiro)

- `packages/shared/src/payments.ts`: schema do corpo de `POST /api/orders/:id/card` (token, bandeira, emissor, parcelas, documento do pagador e o que mais a doc exigir, sem valor); DTO da cobrança com `method`, `installments`, `cardBrand`, `cardLastFour` e o código de recusa; códigos de erro novos (limite de tentativas, cartão indisponível); a resposta das opções de pagamento do pedido (`GET /api/orders/:id/payment-options`: Pix ligado, cartão ligado, máximo de parcelas, tentativas restantes, valor em centavos), que a spec-046 usa para montar o Brick.
- `GET /api/orders/:id/payment`: a cobrança mais recente do pedido, de qualquer método, para a página consultar (o `GET /api/orders/:id/pix` continua existindo).
- `docs/api/pagamentos.md`: endpoints novos, mapa de status do cartão, recusa, em análise, estorno e chargeback.

Commite o contrato antes do resto e avise a Bússola com o hash.

## Arquivos permitidos

- `packages/shared/src/**` (contrato de pagamento liberado nesta spec) e os testes do shared
- `apps/api/src/db/schema.ts` e a migração gerada em `apps/api/drizzle/**` (só a nova, via `npm run db:generate -w @otilc/api`)
- `apps/api/src/payments/**` (client do MP, serviço do cartão, `pix.service.ts` para o cancelamento antes do cartão, `payment-transition.service.ts`, conciliação, webhook, controllers, testes)
- `apps/api/src/orders/**` (só o necessário para expiração e opções de pagamento) e `apps/api/src/admin-orders/**` (método, parcelas e bandeira no detalhe do pedido)
- `apps/api/src/config/env.ts` e o teste dele (`MP_MAX_INSTALLMENTS`)
- `apps/api/test/**` (novos testes e o fake do MP estendido para cartão; os testes existentes só ganham casos, nunca perdem ou afrouxam)
- `apps/api/.env.example` e `infra/vps/stores/example.env` (só `MP_MAX_INSTALLMENTS`, valor de exemplo)
- `docs/api/**`, `README.md` (Roadmap)
- `docs/agents/scorecard.md`: linha da spec-044, em commit separado
- `specs/045-cartao-credito-api.md`
- `e2e/support/db.ts`: só `qrCode` e `qrCodeBase64` fictícios no insert do `seedAlert`, sem mudar asserção (liberado pela Bússola em 2026-12-12, por causa do CHECK da decisão 7)

Precisou mexer em `apps/web/**`, `e2e/**`, workflows, Dockerfiles, compose ou outro caminho? Pare e fale com a Bússola.

## Fora do escopo

- Página de pagamento, Brick, public key, textos da recusa em português (spec-046)
- Débito, cartão salvo, carteira MP, boleto, desconto no Pix, juros absorvidos pela loja no código
- Estorno ou cancelamento pela API, botão de estorno no admin, status de pedido REFUNDED
- CSP
- Credenciais, conta, app e qualquer configuração no painel do MP (são do Pedro); chamada real ao MP no CI ou por agente

## Critérios de aceite

- [ ] Migração nova: `method` com CHECK e pagamentos antigos como `pix`; `installments` com CHECK 1 a 12; `card_brand` e `card_last_four` (CHECK de 4 dígitos); `qr` exigido só no Pix. Expand, compatível com a API anterior; teste de integração com cobrança Pix criada antes da migração continuando válida.
- [ ] Nenhuma coluna, log ou resposta guarda token, número, validade, CVV, nome do titular ou CPF. Teste que captura o log do caminho do cartão e confere a ausência do token e do documento.
- [ ] `POST /api/orders/:id/card` com o fake do MP: aprovado na hora paga o pedido (PAID, baixa de `reserved`/`stock`, e-mail enfileirado) pela mesma transição do webhook; o webhook repetido depois não muda nada (duplicate).
- [ ] O valor cobrado é sempre `orders.total_cents` (com frete); valor no corpo é rejeitado pelo schema. O e-mail do pagador é o do pedido.
- [ ] Parcelas acima de `MP_MAX_INSTALLMENTS` ou abaixo de 1 → 400. `installments` gravado e repassado ao MP.
- [ ] Recusado → cobrança REJECTED com código de recusa do contrato; nova tentativa permitida; a sexta tentativa → 409 com código próprio; teste de concorrência com tentativas simultâneas que não passam de 5.
- [ ] Em análise (`action_required`/`processing`) → PENDING; webhook ou conciliação depois aprova ou recusa; nova cobrança bloqueada enquanto PENDING.
- [ ] Pix PENDING + cartão: o Pix é cancelado no MP antes da cobrança no cartão; sem chamada HTTP dentro da transação de estoque; teste de concorrência Pix × cartão no mesmo pedido termina com no máximo uma cobrança PENDING.
- [ ] Cartão aprovado depois da expiração → `PAID_AFTER_EXPIRY`, pedido não pago, alerta no admin.
- [ ] Estorno (`refunded`) → cobrança REFUNDED, pedido inalterado, alerta; chargeback (`charged_back`) → APPROVED com `PAYMENT_REVERSED`; o admin continua recusando marcar PAID nesses casos.
- [ ] Conciliação cobre cobranças de cartão (PENDING e APPROVED) com os mesmos limites e backoff.
- [ ] `GET /api/orders/:id/payment-options` e `GET /api/orders/:id/payment` respondem conforme o contrato; sem `MP_ACCESS_TOKEN` a API sobe e marca o cartão como indisponível, do jeito que o Pix fica hoje.
- [ ] Admin: detalhe do pedido mostra método, parcelas, bandeira e últimos 4 dígitos.
- [ ] Testes de concorrência de estoque e de deadlock checkout × expiração seguem passando sem alteração nas asserções.
- [ ] `docs/api/pagamentos.md` documenta os endpoints novos e os status do cartão.
- [ ] Linha da spec-044 no `docs/agents/scorecard.md`, coluna Uso: "fim da 044: sessão 13%, semana 2%; a semana renovou depois dos 45% do fim da 043, consumo não mensurável pela diferença".
- [ ] `npm run format:check && npm run typecheck && npm test`, `npm run test:e2e` e `npm run test:e2e:web` verdes. CI inteiro verde (Semgrep e gitleaks incluídos).
- [ ] Antes do merge, o Pedro faz um teste manual no sandbox do MP, com as credenciais de teste dele e os cartões de teste do MP (aprovado, recusado e parcelado), e confirma a mudança de status pelo webhook ou pela conciliação. A Forja deixa no PR o passo a passo com `curl` e placeholders, sem valor real. Nenhum agente executa esse teste.

## Notas para o revisor

- Pagamento: 2ª revisão da Faísca, e o Pedro lê o diff inteiro.
- Procure qualquer caminho em que valor, e-mail ou status vindo do navegador influencie a cobrança ou o status do pedido.
- Token do cartão, CPF e access token fora de log, erro e resposta.
- O retorno síncrono e o webhook usam a mesma transição, com a mesma idempotência; aprovação dupla não pode baixar estoque duas vezes.
- Nenhuma chamada HTTP dentro da transação de estoque, inclusive o cancelamento do Pix.
- O limite de 5 tentativas tem de valer sob concorrência.
- A UNIQUE parcial de uma cobrança PENDING por pedido continua valendo para os dois métodos.
