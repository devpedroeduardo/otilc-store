# API de pagamentos (Pix e cartão de crédito)

Contrato dos endpoints de pagamento por Pix e por cartão de crédito com o Mercado Pago. Decisões na [spec-014](../../specs/014-pix-mercado-pago.md), na [spec-015](../../specs/015-conciliacao-pix.md) (conciliação, cancelamento e alertas), na [spec-021](../../specs/021-pix-api-de-orders.md) (troca para a API de Orders do Mercado Pago) e na [spec-045](../../specs/045-cartao-credito-api.md) (cartão de crédito).
Schemas e DTOs citados aqui estão em [`packages/shared/src/payments.ts`](../../packages/shared/src/payments.ts).

## Regras gerais

- **O valor nunca vem do navegador.** A cobrança usa sempre `orders.totalCents`, lido do banco. Nenhum endpoint aceita valor no corpo.
- O número do cartão, a validade, o CVV e o nome do titular nunca chegam à API: o Card Payment Brick, no navegador, troca esses dados por um token de uso único. O token e o documento do pagador (CPF ou CNPJ) são repassados ao Mercado Pago e não ficam em coluna, log, mensagem de erro nem resposta.
- A loja usa só a API de Orders do Mercado Pago (`/v1/orders`, spec-021): cada cobrança, Pix ou cartão, é uma order com uma transação. `payments.method` diz qual (`pix` ou `credit_card`; as cobranças anteriores à spec-045 são `pix`). `payments.provider_payment_id` guarda o id da order (`ORD` seguido de 26 a 40 letras maiúsculas e dígitos, `mercadoPagoOrderIdSchema`); o id da transação (`PAY…`) não é guardado. Id fora desse formato nunca chega ao Mercado Pago. Enquanto a loja não conhece a order de uma cobrança no cartão, a coluna guarda o marcador `SEM-ORDER-<id da cobrança>` (ver [Cartão sem resposta do Mercado Pago](#cartão-sem-resposta-do-mercado-pago)).
- O status do pagamento vem só da API do Mercado Pago (`GET /v1/orders/{id}`). A notificação do webhook é só um aviso para ir conferir; o status escrito no corpo dela é ignorado.
- Uma transição só. Webhook, verificação sob demanda, conciliação periódica e cancelamento do Pix expirado usam a mesma função para mudar o pedido. A mudança `PENDING_PAYMENT → PAID` é condicional e acontece uma vez, com o mesmo efeito no estoque do painel (`reserved -= qtd` e `stock -= qtd`, ver [admin.md](admin.md)).
- IDs na rota são UUID; ID malformado responde `400`, ID inexistente `404`. As rotas seguem o limite global de requisições (120/min por IP, `429`), menos o webhook, que tem limite próprio de 600/min por IP, e `POST /api/orders/:id/card`, com 10/min por IP (o mesmo do `POST /api/orders`).
- Logs nunca registram access token, token do cartão, documento do pagador, segredo, header de assinatura, QR code nem e-mail ou nome do cliente.
- Erro do Mercado Pago (qualquer status HTTP de erro, inclusive `429`) gera um aviso de diagnóstico no log: método, rota sem o id (ex.: `POST /v1/orders/{id}/cancel`), status HTTP e o código e a mensagem de erro do corpo do Mercado Pago, numa linha, truncada em 120 caracteres, com e-mail, nome e documento do pagador, token do cartão e access token trocados por marcadores. Um código de erro que contenha o access token ou um desses dados sai do log. Sem retry: `429` é tratado como as outras falhas (`503` na criação, falha contada no backoff da conciliação).

### Pix e cartão desligados

O Pix e o cartão dependem de `MP_ACCESS_TOKEN` e `MP_WEBHOOK_SECRET`. Em produção a API não sobe sem elas. Fora de produção, se faltar qualquer uma, os dois ficam desligados: `POST /api/orders/:id/pix` responde `503 PIX_UNAVAILABLE`, `POST /api/orders/:id/card` responde `503 CARD_UNAVAILABLE` e `GET /api/orders/:id/payment-options` traz `enabled: false` nos dois. O resto da loja (catálogo, carrinho, pedido e reserva) continua funcionando.

`MP_MAX_INSTALLMENTS` (inteiro de 1 a 12, padrão 12) é o máximo de parcelas no cartão. Os juros do parcelamento são do cliente: a loja cobra `totalCents` e o Mercado Pago soma os juros à parcela. Parcelamento sem juros é configuração do painel do Mercado Pago e não muda o código. A public key do Brick fica só na loja (spec-046); a API não a usa.

`MP_NOTIFICATION_URL` deixou de existir (spec-021): a API de Orders não aceita URL de notificação na order. Se a variável sobrar no ambiente, é ignorada.

### Webhook no painel do Mercado Pago

A URL do webhook é configurada só no painel: Suas integrações → sua aplicação → Webhooks, evento "Order (Mercado Pago)", com a URL `<URL pública da API>/api/webhooks/mercadopago`, nas abas teste e produção (mesma URL). A assinatura secreta mostrada ali é o `MP_WEBHOOK_SECRET`. Depois da virada para a API de Orders, o evento de Pagamentos pode ser desligado: as notificações `type=payment` que ainda chegarem são ignoradas com `200`.

### Erros

Formato padrão do NestJS. Os erros próprios do Pix trazem também `code` (`pixErrorResponseSchema`), para a loja escolher o texto sem depender da mensagem:

| `code`                | Status | Quando                                                                      | `message` (`pixErrorMessages`)                                                                       |
| --------------------- | ------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `ORDER_NOT_PAYABLE`   | `409`  | Pedido não está `PENDING_PAYMENT` ou o prazo (`expiresAt`) já passou        | Este pedido não pode mais ser pago: ele já foi pago, foi cancelado ou o prazo para pagamento acabou. |
| `PAYMENT_IN_PROGRESS` | `409`  | O pedido tem uma cobrança no cartão `PENDING` (em análise)                  | Já existe um pagamento em análise para este pedido. Aguarde a resposta antes de tentar de novo.      |
| `PIX_UNAVAILABLE`     | `503`  | Pix desligado (variáveis ausentes) ou Mercado Pago fora / resposta inválida | O pagamento por Pix está indisponível no momento. Tente de novo em instantes.                        |

Os erros de `POST /api/orders/:id/card` seguem o mesmo formato, com `cardErrorResponseSchema` e os textos de `cardErrorMessages`:

| `code`                     | Status | Quando                                                                                                                          |
| -------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `INSTALLMENTS_NOT_ALLOWED` | `400`  | Parcelas acima de `MP_MAX_INSTALLMENTS` (o schema já recusa menos de 1 e mais de 12)                                            |
| `ORDER_NOT_PAYABLE`        | `409`  | Como no Pix. Também quando o Pix pendente do pedido já tinha sido pago ao ser cancelado                                         |
| `PAYMENT_IN_PROGRESS`      | `409`  | O pedido tem uma cobrança no cartão `PENDING` (em análise ou ainda sem resposta do Mercado Pago)                                |
| `CARD_ATTEMPTS_EXCEEDED`   | `409`  | O pedido já tem 5 cobranças no cartão com order no Mercado Pago (`CARD_MAX_ATTEMPTS`). O Pix continua disponível                |
| `CARD_UNAVAILABLE`         | `503`  | Cartão desligado, criação recusada pelo Mercado Pago sem order (`400`, `401`, `403`, `429`) ou falha ao cancelar o Pix pendente |

```json
{
  "statusCode": 409,
  "code": "ORDER_NOT_PAYABLE",
  "message": "Este pedido não pode mais ser pago: ele já foi pago, foi cancelado ou o prazo para pagamento acabou.",
  "error": "Conflict"
}
```

## Endpoints

| Método | Rota                              | Corpo / query                                                               | Sucesso                                              | Erros                   |
| ------ | --------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------- |
| `POST` | `/api/orders/:id/pix`             | —                                                                           | `201` `PixChargeDto` (criada) ou `200` (já pendente) | 400, 404, 409, 429, 503 |
| `GET`  | `/api/orders/:id/pix`             | —                                                                           | `200` `PixChargeDto`                                 | 400, 404, 429           |
| `POST` | `/api/orders/:id/card`            | corpo `cardPaymentRequestSchema`                                            | `201` `CardChargeDto`                                | 400, 404, 409, 429, 503 |
| `GET`  | `/api/orders/:id/payment`         | —                                                                           | `200` `PaymentChargeDto`                             | 400, 404, 429           |
| `GET`  | `/api/orders/:id/payment-options` | —                                                                           | `200` `PaymentOptionsDto`                            | 400, 404, 429           |
| `POST` | `/api/webhooks/mercadopago`       | query `mercadoPagoWebhookQuerySchema`, corpo `mercadoPagoWebhookBodySchema` | `200` (inclusive duplicada ou ignorada)              | 400, 401, 429, 500      |

## Detalhes por endpoint

### `PixChargeDto`

```json
{
  "orderId": "3b241101-e2bb-4255-8caf-4136c566a962",
  "orderStatus": "PENDING_PAYMENT",
  "status": "PENDING",
  "amountCents": 25980,
  "qrCode": "00020126580014br.gov.bcb.pix…",
  "qrCodeBase64": "iVBORw0KGgoAAAANSUhEUgAA…",
  "expiresAt": "2026-10-28T15:30:00.000Z"
}
```

| Campo          | Significado                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| `orderId`      | Id do pedido (UUID).                                                                                           |
| `orderStatus`  | Status do pedido no mesmo instante (`PENDING_PAYMENT`, `PAID`, `CANCELED`, `EXPIRED`, `SHIPPED`).              |
| `status`       | Status da cobrança: `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED` ou `REFUNDED`.                              |
| `amountCents`  | Valor cobrado em centavos, igual ao `totalCents` do pedido.                                                    |
| `qrCode`       | Código Pix "copia e cola".                                                                                     |
| `qrCodeBase64` | Imagem PNG do QR code em base64, sem o prefixo `data:` (a loja monta `data:image/png;base64,…`).               |
| `expiresAt`    | Prazo para pagar, com fuso: o vencimento da reserva do pedido. A contagem regressiva da página usa este campo. |

A página considera o pagamento confirmado quando `orderStatus` é `PAID`, e para de consultar quando `orderStatus` sai de `PENDING_PAYMENT` ou quando `expiresAt` passa.

### `POST /api/orders/:id/pix` — cria ou devolve a cobrança

Sem corpo. Chamado pela página do pedido logo depois do checkout.

- Pedido inexistente: `404`.
- Pedido que não está `PENDING_PAYMENT`, ou com `expiresAt` vencido: `409 ORDER_NOT_PAYABLE`. Também quando o pedido deixa de ser pagável enquanto o Mercado Pago cria o Pix (pago ou cancelado pelo painel, ou vencido): a gravação revalida o pedido travado, nada é gravado, o Pix recém-criado é cancelado no Mercado Pago e a resposta é `409 ORDER_NOT_PAYABLE`.
- Já existe cobrança Pix `PENDING` para o pedido: `200` com ela, **sem** chamar o Mercado Pago. Se a cobrança `PENDING` for de cartão (em análise), a resposta é `409 PAYMENT_IN_PROGRESS`.
- Senão, cria a order Pix no Mercado Pago (`POST /v1/orders`) e grava a cobrança: `201`. O Pix vale 31 minutos a partir da criação (`expiration_time` da transação, `PT31M`): a API de Pagamentos exigia no mínimo 30 minutos, mais 1 de folga, e a margem continua a mesma na API de Orders (spec-021). O prazo para pagar continua sendo o `expiresAt` do pedido; um pagamento aprovado depois dele não paga o pedido e gera o alerta `PAID_AFTER_EXPIRY` (decisão do Pedro, Q13). Se a cobrança anterior terminou `REJECTED` ou `CANCELLED` e o pedido ainda pode ser pago, é criada uma nova tentativa.
- Pix desligado, Mercado Pago fora do ar, erro HTTP (inclusive `429`), tempo esgotado ou resposta fora do formato esperado: `503 PIX_UNAVAILABLE`. O pedido e a reserva não mudam.

Corpo enviado ao Mercado Pago (valores fictícios; o valor é sempre o `totalCents` do banco, convertido para texto sem ponto flutuante):

```json
{
  "type": "online",
  "processing_mode": "automatic",
  "external_reference": "3b241101-e2bb-4255-8caf-4136c566a962",
  "description": "Pedido OTILC #42",
  "total_amount": "259.80",
  "payer": { "email": "ana@example.com", "first_name": "Ana" },
  "transactions": {
    "payments": [
      {
        "amount": "259.80",
        "payment_method": { "id": "pix", "type": "bank_transfer" },
        "expiration_time": "PT31M"
      }
    ]
  }
}
```

`payer.first_name` é o primeiro nome de `orders.customer_name` (no sandbox, o nome `APRO` faz o Mercado Pago aprovar o Pix sozinho). A resposta precisa ter exatamente uma transação Pix com `qr_code` e `qr_code_base64` (em `transactions.payments[0].payment_method`); senão é falha do provedor (`503`).

Garantias: no máximo **uma** cobrança `PENDING` por pedido, de qualquer meio (índice único parcial no banco). Duas chamadas simultâneas terminam com uma cobrança só, e as duas respostas trazem a mesma cobrança. A criação de Pix e a de cartão usam a mesma trava por pedido. A chave de idempotência enviada ao Mercado Pago (`X-Idempotency-Key`) é determinística por pedido e tentativa (`otilc-pix-<id do pedido>-<tentativa>`).

### `GET /api/orders/:id/pix` — consulta a cobrança

Sem corpo. Devolve a cobrança Pix mais recente do pedido e o status atual do pedido. A página chama a cada 5 segundos enquanto o pagamento está pendente. Cobranças no cartão não aparecem aqui: para a cobrança mais recente de qualquer meio, use `GET /api/orders/:id/payment`.

- Pedido inexistente ou sem cobrança Pix: `404`.
- Verificação sob demanda: se a cobrança está `PENDING` e o pedido `PENDING_PAYMENT`, a API consulta a order no Mercado Pago e aplica a mesma transição do webhook antes de responder. No máximo uma consulta a cada 20 segundos por pedido, inclusive com chamadas simultâneas; nas demais a resposta vem só do banco. Cobrança com id antigo (numérico, da API de Pagamentos; só existe no banco local) não é consultada: só um aviso no log com o id interno da cobrança.
- Falha do Mercado Pago na verificação não vira erro: a resposta é `200` com o estado atual do banco. Este endpoint nunca responde `503`.

### `POST /api/orders/:id/card` — cobra no cartão de crédito

Chamado pela página do pedido (spec-046) com o que o Card Payment Brick devolve no `onSubmit`. Corpo (`cardPaymentRequestSchema`, valores fictícios):

```json
{
  "token": "cartaoficticio000000000000000000",
  "paymentMethodId": "master",
  "paymentTypeId": "credit_card",
  "installments": 3,
  "payer": { "identification": { "type": "CPF", "number": "12345678909" } },
  "lastFourDigits": "6351",
  "deviceId": "armor.teste-device-id-ficticio"
}
```

| Campo                  | Origem no Brick                                               | Uso                                                                                        |
| ---------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `token`                | `formData.token`                                              | Repassado ao Mercado Pago. Uso único; nunca gravado nem logado                             |
| `paymentMethodId`      | `formData.payment_method_id`                                  | Bandeira, repassada e gravada em `payments.card_brand`                                     |
| `paymentTypeId`        | `additionalData.paymentTypeId`                                | Só `credit_card`; débito é recusado com `400`                                              |
| `installments`         | `formData.installments`                                       | De 1 a 12 no schema e até `MP_MAX_INSTALLMENTS` na API; gravado em `payments.installments` |
| `payer.identification` | `formData.payer.identification`                               | CPF (11 dígitos) ou CNPJ (14), só dígitos. Repassado; nunca gravado nem logado             |
| `lastFourDigits`       | `additionalData.lastFourDigits`                               | Opcional, só para exibir. Gravado em `payments.card_last_four`                             |
| `deviceId`             | `window.MP_DEVICE_SESSION_ID` (o SDK JS do Mercado Pago cria) | Opcional. Repassado no header `X-meli-session-id`; nunca gravado                           |

Qualquer outro campo, como valor, e-mail, status ou `issuer_id`, é recusado com `400`. O valor é `orders.totalCents` e o e-mail do pagador é o do pedido. A API de Orders não tem campo de emissor (a documentação de migração do Mercado Pago diz que o `issuer_id` da API de Pagamentos não tem equivalente direto), por isso o emissor do Brick não é pedido.

Ordem do processamento:

1. Corpo inválido: `400` com os erros do Zod. Parcelas acima de `MP_MAX_INSTALLMENTS`: `400 INSTALLMENTS_NOT_ALLOWED`. Cartão desligado: `503 CARD_UNAVAILABLE`.
2. Pedido inexistente: `404`. Pedido fora de `PENDING_PAYMENT` ou vencido: `409 ORDER_NOT_PAYABLE`.
3. Cobrança `PENDING` no cartão: `409 PAYMENT_IN_PROGRESS`, sem chamar o Mercado Pago. Já com 5 cobranças no cartão: `409 CARD_ATTEMPTS_EXCEEDED`. As duas checagens se repetem no passo 4, sob a trava; aqui elas só evitam a fila.
4. Com a trava do pedido (a mesma da criação do Pix), a API relê as cobranças e o pedido: cobrança no cartão `PENDING` dá `409 PAYMENT_IN_PROGRESS`; 5 cobranças no cartão dão `409 CARD_ATTEMPTS_EXCEEDED`; pedido não pagável dá `409 ORDER_NOT_PAYABLE`. Como a trava é por pedido, tentativas simultâneas nunca passam de 5. Só contam as cobranças que tiveram order no Mercado Pago.
5. Ainda com a trava, um Pix `PENDING` é cancelado no Mercado Pago pelo mesmo caminho do painel (spec-019). Só a requisição que vai criar a cobrança cancela o Pix, e nenhum Pix novo entra no meio. Nenhuma linha de estoque fica travada. Cancelado: segue. Já pago: a transição aplica o pagamento e a resposta é `409 ORDER_NOT_PAYABLE`. Falhou ou o Pix continua pendente: `503 CARD_UNAVAILABLE`, e o Pix segue valendo.
6. Relê o pedido mais uma vez, agora com a linha travada. O webhook, o `GET /payment` e a conciliação podem ter acabado de pagá-lo pelo Pix: nesse caso, `409 ORDER_NOT_PAYABLE` sem cobrar o cartão. Se ele ainda pode ser pago, grava a cobrança `PENDING`, sem id de order, e faz o commit.
7. Cria a order no Mercado Pago (`POST /v1/orders`), já sem transação nem trava no banco, com `X-Idempotency-Key: otilc-card-<id da cobrança>` e `external_reference: card-<id da cobrança>`, as duas únicas por tentativa. `400`, `401`, `403` e `429` provam que não houve order: a cobrança vira `CANCELLED`, não conta no limite e a resposta é `503 CARD_UNAVAILABLE`. Qualquer outra falha é incerta, porque o cartão pode ter sido cobrado: a cobrança segue `PENDING` e a resposta é `201` (ver [Cartão sem resposta do Mercado Pago](#cartão-sem-resposta-do-mercado-pago)).
8. Grava o id da order na cobrança e passa a resposta do Mercado Pago pela mesma transição do webhook. Aprovado na hora: o pedido vira `PAID`, o estoque baixa e o e-mail de confirmação entra na fila, como no Pix. O webhook que chega antes, junto ou depois não vende de novo.
9. Pedido pago por esta cobrança: `201`, mesmo que o prazo tenha passado entre a aprovação e a gravação. Se o pedido deixou de ser pagável por outro motivo durante a chamada, a cobrança ainda `PENDING` é cancelada no Mercado Pago e a resposta é `409 ORDER_NOT_PAYABLE`. Uma aprovação nesse caso vira `PAID_AFTER_EXPIRY` (ou `DUPLICATE_PAYMENT`, se o pedido foi pago por outro caminho), sem pagar o pedido. O cartão pode já ter sido cobrado quando o `409` chega ao cliente: o alerta aparece no painel e o estorno é manual, pelo painel do Mercado Pago, como no Pix pago depois do prazo.

Resposta `201` com o `CardChargeDto`, qualquer que seja o resultado: `APPROVED`, `PENDING` (em análise ou sem resposta do Mercado Pago) ou `REJECTED` com o `declineCode`. Recusado, o cliente pode tentar de novo, com outro cartão ou com Pix, até o pedido vencer ou chegar a 5 tentativas no cartão.

Corpo enviado ao Mercado Pago (valores fictícios):

```json
{
  "type": "online",
  "processing_mode": "automatic",
  "external_reference": "3b241101-e2bb-4255-8caf-4136c566a962",
  "description": "Pedido OTILC #42",
  "total_amount": "259.80",
  "payer": {
    "email": "ana@example.com",
    "identification": { "type": "CPF", "number": "12345678909" }
  },
  "transactions": {
    "payments": [
      {
        "amount": "259.80",
        "payment_method": {
          "id": "master",
          "type": "credit_card",
          "token": "cartaoficticio000000000000000000",
          "installments": 3
        }
      }
    ]
  }
}
```

O Mercado Pago responde `201` com a order, ou `402` quando a order foi criada e a transação falhou. Nos dois casos a API lê a order do corpo (no `402`, em `data` ou na raiz) e grava a cobrança. A resposta precisa ter exatamente uma transação de cartão de crédito. A loja não pede 3DS (`config.online.transaction_security` não é enviado). Se o Mercado Pago ainda assim devolver `action_required/pending_challenge` com `payment_method.transaction_security.url`, a cobrança fica `PENDING` e a URL sai em `challengeUrl`, só nesta resposta.

### `CardChargeDto`

```json
{
  "method": "credit_card",
  "orderId": "3b241101-e2bb-4255-8caf-4136c566a962",
  "orderStatus": "PENDING_PAYMENT",
  "status": "REJECTED",
  "amountCents": 25980,
  "installments": 3,
  "cardBrand": "master",
  "cardLastFour": "6351",
  "declineCode": "INSUFFICIENT_FUNDS",
  "challengeUrl": null,
  "expiresAt": "2026-10-28T15:30:00.000Z"
}
```

| Campo          | Significado                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `method`       | Sempre `credit_card`.                                                                                             |
| `orderStatus`  | Status do pedido no mesmo instante. A página considera pago quando é `PAID`.                                      |
| `status`       | `PENDING` (em análise ou esperando 3DS), `APPROVED`, `REJECTED`, `CANCELLED` ou `REFUNDED`.                       |
| `amountCents`  | O `totalCents` do pedido. Os juros do parcelamento não entram.                                                    |
| `installments` | Parcelas escolhidas.                                                                                              |
| `cardBrand`    | Bandeira (`payment_method.id` do Mercado Pago).                                                                   |
| `cardLastFour` | Últimos 4 dígitos, ou `null` se não vieram.                                                                       |
| `declineCode`  | Motivo da recusa (tabela abaixo), só com `status = REJECTED`; senão `null`.                                       |
| `challengeUrl` | URL `https` do Mercado Pago para o desafio 3DS, só na resposta do `POST` e só com desafio pendente; senão `null`. |
| `expiresAt`    | Prazo para pagar: o vencimento da reserva do pedido.                                                              |

#### Motivo da recusa

A API traduz o `status_detail` da order para um código curto (`cardDeclineCodeSchema`). O código cru do Mercado Pago não sai na resposta; vai só para o log, sem dados do cliente. A loja mostra o texto em português pelo código (spec-046).

| `declineCode`          | `status_detail` do Mercado Pago                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `INSUFFICIENT_FUNDS`   | `insufficient_amount`, `card_insufficient_amount`, `amount_limit_exceeded`                                              |
| `INVALID_DATA`         | `bad_filled_card_data`, `invalid_card_token`                                                                            |
| `REJECTED_BY_BANK`     | `rejected_by_issuer`                                                                                                    |
| `CALL_FOR_AUTHORIZE`   | `required_call_for_authorize`                                                                                           |
| `INVALID_INSTALLMENTS` | `invalid_installments`                                                                                                  |
| `TRY_AGAIN`            | `processing_error`                                                                                                      |
| `TRY_OTHER_CARD`       | qualquer outro, inclusive `high_risk`, `card_disabled`, `max_attempts_exceeded`, `cc_rejected_3ds_challenge` e `failed` |

O código fica em `payments.decline_code`, para que `GET /api/orders/:id/payment` e o painel mostrem o motivo de uma recusa que chegou depois, pelo webhook ou pela conciliação.

### `GET /api/orders/:id/payment` — cobrança mais recente, de qualquer meio

Sem corpo. Devolve a cobrança mais recente do pedido (`PaymentChargeDto`): o `PixChargeDto` com `"method": "pix"` ou o `CardChargeDto` (`challengeUrl` sempre `null` aqui). A verificação sob demanda é a do `GET /api/orders/:id/pix`: com a cobrança `PENDING` e o pedido `PENDING_PAYMENT`, consulta o Mercado Pago no máximo a cada 20 segundos por pedido, e falha do provedor não vira erro. Pedido inexistente ou sem cobrança: `404`.

### `GET /api/orders/:id/payment-options` — meios disponíveis

Sem corpo, sem chamar o Mercado Pago. A página usa a resposta para montar o Brick.

```json
{
  "orderId": "3b241101-e2bb-4255-8caf-4136c566a962",
  "orderStatus": "PENDING_PAYMENT",
  "amountCents": 25980,
  "expiresAt": "2026-10-28T15:30:00.000Z",
  "pix": { "enabled": true },
  "card": { "enabled": true, "maxInstallments": 12, "attemptsLeft": 5 }
}
```

`enabled` é `false` quando o Mercado Pago está desligado no ambiente. `maxInstallments` é o `MP_MAX_INSTALLMENTS`. `attemptsLeft` é `5` menos as cobranças no cartão do pedido que tiveram order no Mercado Pago, nunca abaixo de 0. A resposta sai em qualquer status do pedido; a página decide pelo `orderStatus` e pelo `expiresAt`. Pedido inexistente: `404`.

### `POST /api/webhooks/mercadopago` — notificação do Mercado Pago

Chamada de servidor para servidor: CORS não se aplica. Limite próprio de 600 requisições por minuto por IP (`429` acima disso), folga para as rajadas do Mercado Pago; o resto da API fica em 120/min. Requisição forjada continua barrada pela assinatura.

Exemplo: `POST /api/webhooks/mercadopago?data.id=ORD01JP84C939T20S0P1DN382FQ6K&type=order`

```http
x-signature: ts=1704908010,v1=<HMAC-SHA256 em hexadecimal, 64 caracteres>
x-request-id: bb56a2f1-6aae-46ac-982e-9dcd3581d08e
```

```json
{
  "action": "order.processed",
  "api_version": "v1",
  "application_id": "1234567890",
  "date_created": "2026-10-28T13:04:58.396Z",
  "live_mode": false,
  "type": "order",
  "user_id": "44444",
  "data": { "id": "ORD01JP84C939T20S0P1DN382FQ6K", "status": "processed" }
}
```

Na prova de produção de 2026-11-08 (spec-030), a query chegou com `data.external_reference` além de `data.id` e `type=order`. A loja aceita esse campo e o descarta: o pedido sai da order consultada, e a assinatura usa só `data.id`. Os ids de produção têm o formato `ORD01…` para a order (o que a loja guarda) e `PAY01…` para a transação (não guardado). O Mercado Pago mandou 2 notificações para o mesmo pagamento, uma na criação da order e outra no pagamento. As duas responderam `200` e nenhuma teve efeito duplicado, porque as duas passam pela mesma transição, que paga o pedido uma vez só.

Processamento, nesta ordem:

1. Query validada (`mercadoPagoWebhookQuerySchema`): `data.id` alfanumérico, até 64 caracteres, de qualquer tipo de notificação. Inválida: `400`. Outros campos da query, como `data.external_reference`, são descartados.
2. Assinatura: o header `x-signature` traz `ts` e `v1`. A API calcula HMAC-SHA256 com `MP_WEBHOOK_SECRET` sobre o texto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (`data.id` da query como recebido; também vale a forma em minúsculas, que a documentação do Mercado Pago pede para id alfanumérico, como o das orders) e compara com `v1` usando `timingSafeEqual`, conferindo o tamanho antes. O `ts` é aceito em milissegundos (13 dígitos, como no exemplo canônico da documentação oficial) ou em segundos (até 11 dígitos, como no exemplo de 10 dígitos); outro tamanho é `401`. O texto assinado usa o `ts` cru, como veio no header; a janela usa o valor convertido para o mesmo instante e exige que ele esteja a no máximo 5 minutos do relógio do servidor. Header ausente, repetido ou malformado, `x-request-id` ausente, assinatura diferente ou `ts` fora da janela: `401`, nada é gravado. Fonte do texto assinado: SDK oficial `mercadopago/sdk-nodejs` (`src/utils/webhook`); a unidade do `ts` aparece nos dois formatos na documentação, por isso os dois são aceitos. Com o Pix desligado (variáveis ausentes), o webhook responde `503`.
3. Corpo validado (`mercadoPagoWebhookBodySchema`): só `type` e `data.id` são lidos; todo o resto, inclusive qualquer status, é descartado. Inválido, ou `data.id` do corpo diferente do da query: `400`.
4. `type` diferente de `order` (inclusive `payment`, da API de Pagamentos): `200`, ignorada, sem consultar o Mercado Pago. Com `type=order`, o `data.id` precisa ser id de order (`mercadoPagoOrderIdSchema`); senão (ex.: numérico): `400`. Order que não é de nenhuma cobrança da loja: se há cobrança no cartão sem order, a API consulta a order e confere pela `external_reference` se é a dela; senão, `200`, ignorada **sem** registrar o `x-request-id` (se a notificação chegou antes de a cobrança ser gravada, o reenvio é processado normalmente).
5. `x-request-id` já registrado em `payment_notifications`: `200`, sem reprocessar.
6. Consulta a order no Mercado Pago (`GET /v1/orders/{id}`, fora da transação) e, numa transação, aplica a transição e registra o `x-request-id`. Se a consulta ou a transação falhar: `500`, nada é registrado, e o reenvio do Mercado Pago é processado normalmente.

Mapeamento do status da order (`status` e `status_detail`, nível da order, não da transação) para a cobrança:

| Order (`status/status_detail`)                                                                               | Cobrança                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `created`, `action_required/*` (ex.: `waiting_transfer`, `pending_challenge`), `processing/*`, `in_review/*` | `PENDING`                                                                                                                            |
| `processed/accredited`                                                                                       | `APPROVED`                                                                                                                           |
| `processed/partially_refunded`                                                                               | `APPROVED` + `PAYMENT_REVERSED` (estorno parcial)                                                                                    |
| `refunded/*`                                                                                                 | `REFUNDED` (+ `PAYMENT_REVERSED` se a cobrança estava `APPROVED` ou `PENDING`)                                                       |
| `charged_back/*`                                                                                             | `PAYMENT_REVERSED` na cobrança `APPROVED`, `PENDING` ou `REFUNDED`, e o status não muda; em cobrança `PENDING`, sem classificação    |
| `canceled/*` (com um L) e `failed/expired`                                                                   | `CANCELLED`                                                                                                                          |
| `failed/failed`                                                                                              | `REJECTED`                                                                                                                           |
| `failed` com outro detalhe ou sem detalhe                                                                    | `REJECTED`, com aviso no log com o status e o detalhe. No cartão, também o `declineCode` (ver [Motivo da recusa](#motivo-da-recusa)) |
| qualquer outro (`processed` com outro detalhe ou sem detalhe, status de topo desconhecido)                   | sem classificação: o status da cobrança não muda, e a resposta vai para o log                                                        |

Valor e moeda vêm da order: `total_amount` (texto, ex.: `"259.80"`) vira centavos sem ponto flutuante; formato inválido é falha do provedor. No Pix, `total_paid_amount`, quando vier, também precisa ser igual ao total do pedido, inclusive em `processed/partially_refunded` (spec-030). No cartão, `total_paid_amount` pode passar do total, porque os juros do parcelamento são do cliente, mas nunca ficar abaixo dele. No estorno parcial, o Mercado Pago mantém `total_paid_amount` e `transactions.payments[].paid_amount` no total, e o `status_detail` da order e da transação vira `partially_refunded`. O valor devolvido só aparece em `transactions.refunds[].amount`, que a loja não lê (prova de produção de 2026-11-08: estorno de R$ 0,50 num Pix de R$ 1,00, com o reembolso em status `processed`). Moeda: `currency_id` (ou `currency`) quando vier; senão vale `BRL` se `country_code` for `BRA`.

Efeito da transição, pela order vinda da consulta ao Mercado Pago ("aprovada" = `processed/accredited` ou `processed/partially_refunded`):

| Situação                                                                                                                                                             | Pedido                   | Estoque                           | Cobrança                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------- | --------------------------------------------------------------------------------- |
| aprovada, referência = pedido, valor = `totalCents`, valor pago aceito pela regra acima, moeda `BRL`, pedido `PENDING_PAYMENT`, aprovação `<= expiresAt`             | vira `PAID` (uma vez só) | `reserved -= qtd`, `stock -= qtd` | `APPROVED`                                                                        |
| aprovada com pedido já `EXPIRED` ou `CANCELED`                                                                                                                       | não muda                 | não muda                          | `APPROVED`, alerta `PAID_AFTER_EXPIRY` (estorno manual)                           |
| aprovada, pedido ainda `PENDING_PAYMENT`, aprovação `> expiresAt`                                                                                                    | não muda                 | não muda                          | `APPROVED`, alerta `PAID_AFTER_EXPIRY` (estorno manual)                           |
| aprovada com valor, moeda ou referência divergente, ou valor pago recusado pela regra acima                                                                          | não muda                 | não muda                          | alerta `AMOUNT_MISMATCH`                                                          |
| aprovada com pedido já `PAID` ou `SHIPPED` por outro caminho                                                                                                         | não muda                 | não muda                          | alerta `DUPLICATE_PAYMENT`                                                        |
| primeira vez vista já `processed/partially_refunded`                                                                                                                 | como as linhas acima     | como as linhas acima              | também alerta `PAYMENT_REVERSED`                                                  |
| cobrança já `APPROVED` e `refunded`, `charged_back` ou `processed/partially_refunded`, ou cobrança `PENDING` ou `REFUNDED` e `charged_back` (estorno ou contestação) | não muda                 | não muda                          | alerta `PAYMENT_REVERSED`; `refunded` vira `REFUNDED`                             |
| `failed`, `canceled` com a cobrança ainda `PENDING`                                                                                                                  | não muda                 | não muda                          | status atualizado                                                                 |
| `refunded` com a cobrança ainda `PENDING` (estornada antes de ser vista aprovada)                                                                                    | não muda                 | não muda                          | `REFUNDED`, sem `approved_at`, alerta `PAYMENT_REVERSED` (spec-032)               |
| status sem classificação, inclusive `charged_back` com a cobrança ainda `PENDING` (que também tem o alerta da linha acima)                                           | não muda                 | não muda                          | não muda (log; com a cobrança `PENDING`, a rodada de conciliação conta uma falha) |

Uma cobrança nunca volta para `PENDING`, e só uma `PENDING` vira `REJECTED`, `CANCELLED` ou `REFUNDED` por esta linha: uma resposta atrasada (`canceled` do cancelamento, por exemplo) não faz uma `APPROVED` ou `REFUNDED` regredir, e uma `APPROVED` só vira `REFUNDED` pelo estorno. `REFUNDED` é final: nem um `processed` atrasado a aprova de novo ou paga o pedido. Uma `PENDING` que o Mercado Pago já mostra `refunded` (aprovada e estornada entre duas consultas) vira `REFUNDED` com o alerta `PAYMENT_REVERSED` (spec-032), porque o dinheiro entrou e saiu sem a loja ver a aprovação. O `approved_at` fica nulo, o pedido e o estoque não mudam (com o pedido `PENDING_PAYMENT`, a reserva segue até a expiração), e o log ganha um aviso com o id da order e do pedido.

Momento da aprovação: a API de Orders não traz data de aprovação (nem na order nem na transação; referência do `GET /v1/orders/{id}`, conferida na spec-021). Vale o `last_updated_date` da order na primeira vez que a loja a vê aprovada; mudanças depois disso (ex.: estorno) não mexem em `approved_at`. Sem `last_updated_date`, vale a hora da consulta, com aviso no log, porque essa data decide se o pagamento entrou no prazo do pedido.

Limite conhecido (spec-028): numa order vista pela primeira vez já em `processed/partially_refunded`, o `last_updated_date` pode ser a data do estorno. Se essa data passar do vencimento, um pagamento feito no prazo cai em `PAID_AFTER_EXPIRY`: o pedido e o estoque não mudam, e o admin recebe esse alerta e o `PAYMENT_REVERSED`. O repositório não prova o que o Mercado Pago faz com esse campo.

Reprocessar um pagamento já aprovado não faz nada. A transação trava o pedido e depois as variações, na mesma ordem do job de expiração e do painel, então webhook e expiração simultâneos terminam com o pedido `PAID` ou `EXPIRED`, nunca os dois.

### Alertas

Os alertas não aparecem na API pública; ficam no banco, no log e no painel de alertas do admin (`/admin/alerts`, rotas em [admin.md](admin.md#alertas-de-pagamento-spec-018)):

| Alerta                   | Quando                                                                                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAID_AFTER_EXPIRY`      | Aprovado depois do prazo do pedido, ou com o pedido `EXPIRED`/`CANCELED`                                                                                                                                                                            |
| `AMOUNT_MISMATCH`        | Aprovado com valor, moeda ou referência diferente do pedido                                                                                                                                                                                         |
| `DUPLICATE_PAYMENT`      | Aprovado com o pedido já `PAID` ou `SHIPPED` por outro caminho                                                                                                                                                                                      |
| `PAYMENT_REVERSED`       | Estornado (`refunded`, `processed/partially_refunded`) depois de aprovado, estornado (`refunded`) antes de ser visto aprovado (spec-032), ou contestado (`charged_back`) antes da aprovação (spec-029), depois dela ou depois do estorno (spec-032) |
| `RECONCILIATION_STOPPED` | A conciliação fez 8 consultas seguidas sem resultado, por erro ou por resposta sem classificação numa cobrança `PENDING`, e parou de consultar o pagamento (spec-020, spec-028); o status dele não muda                                             |

- Os alertas se acumulam (decisão do Pedro na spec-015): a tabela `payment_alerts` guarda todos os alertas de cada pagamento, com data, e nenhum apaga ou substitui outro. Exemplo: um Pix pago depois do prazo e depois estornado termina com `PAID_AFTER_EXPIRY` e `PAYMENT_REVERSED`.
- Cada tipo de alerta aparece no máximo uma vez por pagamento (`UNIQUE (payment_id, alert)`): repetir a mesma notificação não grava nem registra nada de novo.
- Resolução (spec-018): o admin marca o alerta como resolvido no painel (`resolved_at`, `resolved_by`); o alerta continua no histórico. Resolver não muda pagamento, pedido nem `payments.alert`.
- Reabertura: só `RECONCILIATION_STOPPED`. Se a conciliação parar de novo num pagamento cujo alerta já foi resolvido (retomada e mais 8 falhas), o mesmo alerta volta a abrir, com `created_at` novo e novo aviso no log; aberto, segue intacto. Os demais tipos não reabrem: `PAYMENT_REVERSED` é regravado em toda sincronização de um `charged_back` ou estorno parcial (o status da cobrança não muda) e reabriria sempre, e os outros só nascem na primeira aprovação. Por isso um `charged_back` que chega depois de um estorno total cujo `PAYMENT_REVERSED` já foi resolvido fica só no aviso do log (spec-032).
- Contestação antes da aprovação (spec-029): `charged_back/*` numa cobrança `PENDING` grava `PAYMENT_REVERSED` já na primeira resposta, venha da conciliação, do webhook, da verificação sob demanda ou da resposta do cancelamento, e também com o pedido `EXPIRED` ou já pago por outro caminho. A cobrança segue `PENDING`, sem `approved_at`, e pedido e estoque não mudam. A resposta continua sem classificação: a rodada de conciliação conta a falha e, na 8ª, grava `RECONCILIATION_STOPPED`. O painel lista os dois alertas, um item para cada, e `payments.alert` fica com `PAYMENT_REVERSED`, que veio primeiro.
- Estorno antes da aprovação e contestação depois do estorno (spec-032): `refunded` numa cobrança `PENDING` grava `PAYMENT_REVERSED` na mesma transição que a faz `REFUNDED`. Vale para a conciliação, o webhook, a verificação sob demanda e a resposta do cancelamento (na expiração ou no painel), com o pedido `PENDING_PAYMENT`, `EXPIRED` ou `PAID`. Se o painel marca pago um pedido cujo Pix o Mercado Pago já estornou, o pedido fica `PAID` e o alerta avisa. `charged_back/*` numa cobrança `REFUNDED` também grava `PAYMENT_REVERSED`, com a cobrança, o pedido e o estoque como estavam. Esse caso só chega pelo webhook, porque a conciliação não seleciona cobranças `REFUNDED`. Se a `REFUNDED` veio de uma `APPROVED`, o alerta já existe e não duplica. O sandbox não mostrou nenhuma dessas duas respostas; os testes usam simulação.
- `payments.alert` guarda só o primeiro alerta do pagamento e nunca é sobrescrita.
- Todo alerta novo gera um aviso (`warn`) no log com o id do pagamento, o id do pedido e o alerta, sem dados do cliente.
- O estorno ao cliente continua manual, no painel do Mercado Pago.

### Cartão: em análise, prazo, estorno e contestação

O cartão usa a mesma transição, o mesmo webhook, a mesma idempotência por `x-request-id` e a mesma conciliação do Pix. Nenhuma decisão de aprovação vem do navegador.

- A `external_reference` da order do cartão é `card-<id da cobrança>`; a do Pix é o id do pedido. Cada uma tem de bater para a aprovação pagar o pedido.
- Em análise (`processing/*`, `in_review/*`) ou esperando 3DS (`action_required/*`): a cobrança fica `PENDING` até o webhook ou a conciliação trazerem o resultado. Enquanto isso, nenhuma cobrança nova (cartão ou Pix) entra no pedido.
- Aprovação depois do prazo: a mesma regra do Pix, `PAID_AFTER_EXPIRY`. O pedido não é pago, o admin vê o alerta e o estorno é manual no painel do Mercado Pago. A API não chama estorno.
- Estorno (`refunded`), só pelo painel do Mercado Pago: a cobrança vira `REFUNDED` com o alerta `PAYMENT_REVERSED`. O pedido e o estoque não mudam.
- Contestação (`charged_back`): como no Pix, a cobrança aprovada fica `APPROVED` com o alerta `PAYMENT_REVERSED`, e o pedido e o estoque não mudam. A defesa da contestação é feita no painel do Mercado Pago.
- O painel continua recusando marcar como pago um pedido com cobrança `REFUNDED` ou com `PAYMENT_REVERSED` (spec-035), seja de Pix ou de cartão.
- A expiração do pedido e o painel (ao marcar pago ou cancelar) cancelam no Mercado Pago a cobrança `PENDING` do pedido, de qualquer meio, pelo caminho descrito em [Cancelamento do Pix quando o pedido expira](#cancelamento-do-pix-quando-o-pedido-expira).

### Cartão sem resposta do Mercado Pago

A API grava a cobrança no cartão antes de chamar o Mercado Pago. Se a resposta não chega (rede, tempo esgotado, `5xx`, `409`, `402` sem order reconhecível, corpo fora do formato) ou a API cai no meio, a cobrança fica `PENDING`, sem id de order, e o cartão pode ter sido cobrado. O `POST /card` responde `201` com `status: "PENDING"`, como num cartão em análise.

- Bloqueio: enquanto ela está `PENDING`, Pix e cartão respondem `409 PAYMENT_IN_PROGRESS`.
- Recuperação: o `GET /payment`, a conciliação, o painel e a expiração do pedido buscam a order pela referência da cobrança (`GET /v1/orders?external_reference=card-<id>`, com `begin_date` e `end_date`, que a API exige). O webhook de uma order que a loja não conhece chega ao mesmo resultado pela `external_reference` da order. Achada, a cobrança recebe o id, o estado dela é aplicado pela transição de sempre e a tentativa passa a contar no limite. O marcador `SEM-ORDER-…` nunca é enviado ao Mercado Pago.
- Liberação: passados 2 minutos da chamada, uma busca que responde que não há order muda a cobrança para `CANCELLED`, e o cliente pode pagar de novo. O prazo é escolha da loja: a documentação do Mercado Pago não diz em quanto tempo uma order nova aparece na busca. Busca com falha ou resultado ambíguo não libera; a conciliação conta a falha e, na 8ª seguida, grava `RECONCILIATION_STOPPED`.
- Depois da liberação, a conciliação ainda busca a order por 24 horas (ver a seleção, abaixo). Se ela aparecer aprovada, paga o pedido ou gera `DUPLICATE_PAYMENT` ou `PAID_AFTER_EXPIRY`. Se aparecer em análise, a cobrança volta a `PENDING`; com outra cobrança `PENDING` no pedido, ela segue `CANCELLED` e a conciliação a acompanha até o resultado.
- Painel: marcar como pago ou cancelar o pedido busca a order antes. Sem confirmação do Mercado Pago dentro dos 2 minutos, a resposta é `502` e nada muda.

## Conciliação periódica

A API confere sozinha os pagamentos com o Mercado Pago (Pix e cartão, pelas mesmas regras), para corrigir o que o webhook e a verificação sob demanda perderam. Roda dentro da API, a cada `PAYMENT_RECONCILIATION_INTERVAL_MS` (padrão 5 minutos; de 30 s a 1 h), só com o Pix ligado.

- Seleção, até 50 pagamentos por rodada, os nunca conferidos primeiro (`last_checked_at` nulo, depois o mais antigo):
  - `PENDING` criados há mais de 2 minutos (o webhook costuma chegar antes) e há menos de 24 horas;
  - `APPROVED` nos últimos 7 dias e não conferidos há 6 horas, para pegar estorno e contestação;
  - cobrança no cartão `CANCELLED` com consulta marcada (`next_check_at`), criada há menos de 24 horas: a tentativa liberada sem order. Vem por último no lote, só nas vagas que sobram, com o backoff abaixo e sem alerta;
  - nunca um pagamento conferido há menos de 20 segundos (pela verificação sob demanda ou por outra rodada);
  - nunca um pagamento em espera de nova tentativa (`next_check_at` no futuro) nem um que chegou ao teto de falhas (ver abaixo).
- Várias instâncias: a rodada reivindica os pagamentos num único comando (`FOR UPDATE SKIP LOCKED` e `last_checked_at = now()`). Uma instância pula o que outra está reivindicando e, depois do commit, o descarta pela regra dos 20 segundos. Duas rodadas simultâneas nunca consultam o mesmo pagamento.
- Sem trava aberta: a consulta ao Mercado Pago só acontece depois de a reivindicação terminar; a mudança de estado é a mesma transição do webhook (tabela acima).
- Id antigo (numérico, da API de Pagamentos; só existe no banco local, produção não tem): o pagamento é pulado sem consultar o Mercado Pago, sem contar falha e sem `RECONCILIATION_STOPPED`, com um aviso no log com o id interno da cobrança, e fica 24 horas fora da seleção (`next_check_at`). Na seleção, ids de order vêm antes dos antigos: ids antigos só usam vagas que sobram no lote e nunca impedem a conferência de um pagamento válido. O pulado não entra no `checked` da rodada.
- Falha (erro, `429`, tempo esgotado, order não encontrada no Mercado Pago ou resposta sem classificação numa cobrança `PENDING`; todas contam igual): a rodada segue para o próximo, e um único `UPDATE` (só se ninguém conferiu o pagamento no meio) soma 1 em `payments.check_failures`, agenda a próxima tentativa em `next_check_at` e devolve o `last_checked_at` de antes da reivindicação, então um `APPROVED` não espera as 6 horas, só o backoff. Aviso (`warn`) no log com o id do pagamento, o contador e a próxima tentativa. Resposta sem classificação é `processed` com outro detalhe ou sem detalhe, `charged_back/*` ou status de topo desconhecido (spec-028). Numa cobrança `APPROVED` ela não conta falha, e a reconsulta de 6 horas continua. Numa cobrança `PENDING`, `charged_back/*` também grava `PAYMENT_REVERSED` na primeira resposta (spec-029), e a falha conta do mesmo jeito.
- Backoff (spec-020): depois da n-ésima falha seguida, a próxima tentativa fica para daqui a `intervalo × 2^(n−1)`, no máximo 1 hora. No padrão de 5 minutos: 5, 10, 20, 40, 60, 60 e 60 minutos. Um pagamento que falha sempre não volta mais ao topo de toda rodada, então pagamentos quebrados não ocupam o lote dos saudáveis.
- Teto: na 8ª falha seguida (cerca de 4 h 15 no padrão; 8 consultas em vez de ~288 em 24 h), a conciliação para de consultar o pagamento e grava o alerta `RECONCILIATION_STOPPED` (uma vez só), com um `error` no log. O pagamento continua `PENDING` ou `APPROVED`; pedido e estoque não mudam. Webhook, expiração, verificação sob demanda e cancelamento pelo painel seguem iguais. Para retomar, o admin usa "Retomar conciliação" no alerta, no painel (`POST /api/admin/alerts/:id/resume-reconciliation`, spec-018): zera `check_failures` e `next_check_at`, sem consultar o Mercado Pago nem resolver o alerta.
- Sucesso zera: resposta do Mercado Pago que passa pela transição (conciliação, webhook, verificação sob demanda ou resposta do cancelamento) zera `check_failures` e `next_check_at`, inclusive para um pagamento no teto, que volta ao fluxo normal. A exceção é a resposta sem classificação numa cobrança `PENDING`, que nunca zera: só a rodada de conciliação soma a falha, e webhook, verificação sob demanda e cancelamento não somam nem zeram (spec-028). O alerta `RECONCILIATION_STOPPED` já gravado fica como histórico. A reivindicação grava `next_check_at = now()` como marca da consulta em andamento; uma resposta aplicada no meio (ex.: webhook) apaga a marca, e uma falha dessa rodada que chegue depois não conta, mesmo com o contador já zerado.

## Cancelamento do Pix quando o pedido expira

O job de expiração (a cada minuto) devolve o estoque dos pedidos vencidos e, depois do commit, cancela no Mercado Pago a order do Pix `PENDING` de cada um deles (`POST /v1/orders/{id}/cancel`, sem corpo, com `X-Idempotency-Key: otilc-pix-cancel-<id da order>`, a mesma em toda repetição; mesmo timeout das outras chamadas, resposta validada). A resposta passa pela mesma transição:

- `canceled`: a cobrança vira `CANCELLED`.
- Order não cancelável (o Mercado Pago recusa com um `4xx` que não é `401`, `403`, `404`, `408` nem `429`; ex.: `order_already_canceled`, ou a order já `processed`): a API consulta a order (`GET`) e aplica o estado real. Já paga (o cliente pagou antes de o cancelamento chegar): o pedido continua `EXPIRED` e a cobrança ganha o alerta `PAID_AFTER_EXPIRY`. Já cancelada ou vencida no Mercado Pago: `CANCELLED`. Já estornada (`refunded`): a cobrança vira `REFUNDED` com o alerta `PAYMENT_REVERSED`, e o pedido continua `EXPIRED` (spec-032).
- Falha no cancelamento ou na consulta (rede, `5xx`, `429`...): só aviso no log. O estoque já foi devolvido e a conciliação confere o pagamento depois, dentro da janela de 24 horas.

A expiração local continua mandando. A validade do Pix no Mercado Pago (31 minutos) e o prazo do pedido (30 minutos) não mudam; o `expiration_time` da order é só a rede de segurança, e o cancelamento fecha o minuto de diferença entre os dois.

O Pix `PENDING` também é cancelado quando o admin marca o pedido como pago ou o cancela pelo painel, **antes** de o status mudar (falha = nada muda); ver [admin.md](admin.md#cancelamento-do-pix-ao-marcar-pago-ou-cancelar-spec-019).
