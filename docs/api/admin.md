# API do painel administrativo

Contrato dos endpoints `/api/admin/**`. Decisões de autenticação em [ADR 0002](../adr/0002-autenticacao-admin.md).
Schemas e DTOs citados aqui estão em [`packages/shared/src/admin.ts`](../../packages/shared/src/admin.ts) e, os de alertas, em [`packages/shared/src/alerts.ts`](../../packages/shared/src/alerts.ts).

## Regras gerais

### Sessão e cookie

- O login cria uma linha em `admin_sessions` com o hash SHA-256 (hex) de um token aleatório de 32 bytes. O token puro só existe no cookie.
- Cookie `admin_session`: `HttpOnly`, `SameSite=Strict`, `Secure` em produção, `Path=/`, `Max-Age=28800` (8 horas). A sessão no banco expira no mesmo instante (`expires_at`).
- Toda rota, exceto `POST /api/admin/session`, exige sessão válida: cookie presente, hash encontrado, `expires_at` no futuro e usuário `active`. Caso contrário: `401`.
- O navegador fala com a API pela origem da loja: o Next.js reescreve `/api/admin/:path*` para `${API_URL}/api/admin/:path*`. O CORS da API continua fechado.

### CSRF

- `SameSite=Strict` no cookie, e
- requisições `POST`, `PATCH`, `PUT` e `DELETE` em `/api/admin/**` cujo header `Origin` seja diferente de `WEB_ORIGIN` (ou esteja ausente) recebem `403` antes de qualquer outra verificação, inclusive o login.

### Papéis

Cada endpoint exige uma ação (`AdminAction`); `canRole(role, action)` decide. Papel sem permissão: `403`.

| Ação                 | OWNER | STAFF |
| -------------------- | :---: | :---: |
| `product:read`       |  sim  |  sim  |
| `product:create`     |  sim  |  não  |
| `product:update`     |  sim  |  não  |
| `variant:create`     |  sim  |  não  |
| `stock:update`       |  sim  |  sim  |
| `order:read`         |  sim  |  sim  |
| `order:updateStatus` |  sim  |  sim  |

STAFF não edita nenhum campo de produto (nem preço, nem nome, nem status) e não cria variação. "Papel mínimo" abaixo: `STAFF` = qualquer admin logado; `OWNER` = só o dono.

### Erros

Formato padrão do NestJS. Erro de validação (Zod, via `ZodValidationPipe`) traz a lista de campos:

```json
{
  "statusCode": 400,
  "message": "Dados inválidos.",
  "errors": [{ "field": "priceCents", "message": "Number must be greater than 0" }]
}
```

```json
{
  "statusCode": 409,
  "message": "Transição de status inválida: SHIPPED → PAID.",
  "error": "Conflict"
}
```

Comuns a todas as rotas autenticadas: `401` sem sessão válida, `403` por papel ou `Origin`, `429` por limite de requisições. IDs na rota são UUID; ID malformado responde `400`, ID inexistente `404`. Campos desconhecidos no corpo são descartados.

## Endpoints

| Método   | Rota                                          | Papel mínimo | Ação                 | Corpo / query                  | Sucesso                                  | Erros                             |
| -------- | --------------------------------------------- | ------------ | -------------------- | ------------------------------ | ---------------------------------------- | --------------------------------- |
| `POST`   | `/api/admin/session`                          | público      | —                    | `adminLoginSchema`             | `200` `AdminUserDto` + cookie            | 400, 401, 403, 429                |
| `DELETE` | `/api/admin/session`                          | STAFF        | —                    | —                              | `204` + cookie limpo                     | 401, 403                          |
| `GET`    | `/api/admin/me`                               | STAFF        | —                    | —                              | `200` `AdminUserDto`                     | 401                               |
| `GET`    | `/api/admin/products`                         | STAFF        | `product:read`       | —                              | `200` `AdminProductDto[]`                | 401, 403                          |
| `GET`    | `/api/admin/products/:id`                     | STAFF        | `product:read`       | —                              | `200` `AdminProductDto`                  | 400, 401, 403, 404                |
| `POST`   | `/api/admin/products`                         | OWNER        | `product:create`     | `adminProductInputSchema`      | `201` `AdminProductDto`                  | 400, 401, 403, 409, 422           |
| `PATCH`  | `/api/admin/products/:id`                     | OWNER        | `product:update`     | `adminProductPatchSchema`      | `200` `AdminProductDto`                  | 400, 401, 403, 404, 409, 422      |
| `POST`   | `/api/admin/products/:id/variants`            | OWNER        | `variant:create`     | `adminVariantInputSchema`      | `201` `AdminVariantDto`                  | 400, 401, 403, 404, 409           |
| `PUT`    | `/api/admin/variants/:id/stock`               | STAFF        | `stock:update`       | `adminStockUpdateSchema`       | `200` `AdminVariantDto`                  | 400, 401, 403, 404, 409           |
| `GET`    | `/api/admin/orders`                           | STAFF        | `order:read`         | query `adminOrderQuerySchema`  | `200` `Paginated<AdminOrderListItemDto>` | 400, 401, 403                     |
| `GET`    | `/api/admin/orders/:id`                       | STAFF        | `order:read`         | —                              | `200` `AdminOrderDetailDto`              | 400, 401, 403, 404                |
| `PATCH`  | `/api/admin/orders/:id/status`                | STAFF        | `order:updateStatus` | `adminOrderStatusUpdateSchema` | `200` `AdminOrderDetailDto`              | 400, 401, 403, 404, 409, 502, 503 |
| `GET`    | `/api/admin/alerts`                           | STAFF        | `order:read`         | query `adminAlertQuerySchema`  | `200` `Paginated<AdminAlertDto>`         | 400, 401, 403                     |
| `POST`   | `/api/admin/alerts/:id/resolve`               | STAFF        | `order:updateStatus` | —                              | `200` `AdminAlertDto`                    | 400, 401, 403, 404, 409           |
| `POST`   | `/api/admin/alerts/:id/resume-reconciliation` | STAFF        | `order:updateStatus` | —                              | `200` `AdminAlertDto`                    | 400, 401, 403, 404, 409           |

## Detalhes por endpoint

### `POST /api/admin/session` — login

Público, mas sujeito ao CSRF por `Origin`. Limite: **5 tentativas por minuto por IP** (`429`).
O e-mail é normalizado pelo schema (`trim` + minúsculas). E-mail inexistente, senha errada e usuário inativo devolvem o **mesmo** `401` com a mesma mensagem.

```json
{ "email": "dono@example.com", "password": "teste-nao-e-uma-senha-real" }
```

`200`, com `Set-Cookie: admin_session=<token>; Path=/; Max-Age=28800; HttpOnly; SameSite=Strict` (+ `Secure` em produção):

```json
{ "id": "6f1c…", "email": "dono@example.com", "name": "Dono", "role": "OWNER" }
```

`401`: `{ "statusCode": 401, "message": "E-mail ou senha inválidos.", "error": "Unauthorized" }`

### `DELETE /api/admin/session` — logout

Apaga a sessão do banco e responde `204` com o cookie expirado (`Max-Age=0`, mesmos atributos, inclusive `Path=/`). Revogação é imediata.

### `GET /api/admin/me`

Devolve o `AdminUserDto` da sessão (mesmo formato do login). Nunca inclui `password_hash` nem `token_hash`.

### `GET /api/admin/products`

Todos os produtos, inclusive `DRAFT`, `RESERVED` e `SOLD_OUT`, do mais novo para o mais antigo. Cada item é um `AdminProductDto`.

### `GET /api/admin/products/:id`

```json
{
  "id": "0b3e…",
  "slug": "camiseta-veja-alem",
  "name": "Camiseta Veja Além",
  "brand": "OTILC",
  "description": "Algodão 100%.",
  "note": null,
  "priceCents": 12990,
  "condition": null,
  "status": "ACTIVE",
  "featured": true,
  "weightGrams": 300,
  "lengthCm": 30,
  "widthCm": 25,
  "heightCm": 4,
  "category": { "slug": "camisetas", "name": "Camisetas" },
  "images": [{ "url": "https://…/frente.jpg", "alt": "Camiseta preta, frente" }],
  "variants": [
    { "id": "9a2d…", "sku": "CAM-VA-P", "size": "P", "color": "Preto", "stock": 5, "reserved": 1 }
  ],
  "createdAt": "2026-10-08T12:00:00.000Z",
  "updatedAt": "2026-10-08T12:00:00.000Z"
}
```

### `POST /api/admin/products` — só OWNER

```json
{
  "slug": "camiseta-veja-alem",
  "name": "Camiseta Veja Além",
  "brand": "OTILC",
  "description": "Algodão 100%.",
  "priceCents": 12990,
  "condition": null,
  "status": "DRAFT",
  "featured": false,
  "categorySlug": "camisetas",
  "weightGrams": 300,
  "lengthCm": 30,
  "widthCm": 25,
  "heightCm": 4
}
```

Peso e medidas são do produto já embalado e entram na cotação do frete ([frete.md](frete.md)): `weightGrams` inteiro de 1 a 30000, `lengthCm`, `widthCm` e `heightCm` inteiros de 1 a 200, todos obrigatórios no cadastro (`CHECK > 0` no banco). Produtos cadastrados antes da spec-044 ficaram com 300 g e 30 × 25 × 4 cm.

`201` com o `AdminProductDto` criado (sem variações). Erros: `409` slug já usado; `422` `categorySlug` inexistente.

### `PATCH /api/admin/products/:id` — só OWNER

Qualquer subconjunto não vazio dos campos do cadastro, com as mesmas regras (corpo vazio ou só com campos desconhecidos é `400`). Atualiza `updatedAt`.

```json
{ "priceCents": 9990, "featured": true }
```

`200` com o `AdminProductDto` atualizado. Erros: `404`; `409` slug já usado; `422` categoria inexistente.

### `POST /api/admin/products/:id/variants` — só OWNER

```json
{ "sku": "CAM-VA-M", "size": "M", "color": "Preto", "stock": 3 }
```

`201`:

```json
{ "id": "c41f…", "sku": "CAM-VA-M", "size": "M", "color": "Preto", "stock": 3, "reserved": 0 }
```

Erros: `404` produto inexistente; `409` SKU já usado ou mesma combinação tamanho/cor no produto.

### `PUT /api/admin/variants/:id/stock`

Define o estoque total (não é incremento).

```json
{ "stock": 2 }
```

`200` com o `AdminVariantDto` atualizado. `409` se `stock` ficar abaixo de `reserved` (unidades presas em pedidos aguardando pagamento):

```json
{
  "statusCode": 409,
  "message": "O estoque não pode ficar abaixo das 3 unidades reservadas.",
  "error": "Conflict"
}
```

A verificação deve ser feita no próprio `UPDATE` (`WHERE reserved <= novo estoque`), não só lendo antes, para não competir com uma reserva simultânea. O `CHECK variants_reserved_range` do banco é a última barreira.

### `GET /api/admin/orders`

Query: `status` (opcional, um de `PENDING_PAYMENT`, `PAID`, `CANCELED`, `EXPIRED`, `SHIPPED`), `pagina` (padrão 1, de 1 a 500), `porPagina` (padrão 20, de 1 a 100). Do mais novo para o mais antigo.

`GET /api/admin/orders?status=PAID&pagina=1`:

```json
{
  "items": [
    {
      "id": "e7a0…",
      "number": 42,
      "status": "PAID",
      "customerName": "Ana Souza",
      "totalCents": 25980,
      "itemCount": 2,
      "expiresAt": "2026-10-08T12:30:00.000Z",
      "createdAt": "2026-10-08T12:00:00.000Z"
    }
  ],
  "page": 1,
  "perPage": 20,
  "total": 1,
  "totalPages": 1
}
```

### `GET /api/admin/orders/:id`

```json
{
  "id": "e7a0…",
  "number": 42,
  "status": "PAID",
  "customerName": "Ana Souza",
  "customerEmail": "ana@example.com",
  "customerPhone": "+5585999990000",
  "subtotalCents": 25980,
  "shippingCents": 2379,
  "totalCents": 28359,
  "shipping": {
    "method": "carrier",
    "serviceName": "PAC",
    "carrierName": "Correios",
    "deliveryDays": 9,
    "pickupAddress": null,
    "address": {
      "cep": "00010000",
      "street": "Rua de Exemplo",
      "number": "100",
      "complement": null,
      "district": "Centro",
      "city": "Cidade Exemplo",
      "state": "CE"
    }
  },
  "expiresAt": "2026-10-08T12:30:00.000Z",
  "createdAt": "2026-10-08T12:00:00.000Z",
  "items": [
    {
      "variantId": "9a2d…",
      "sku": "CAM-VA-P",
      "productName": "Camiseta Veja Além",
      "size": "P",
      "unitPriceCents": 12990,
      "quantity": 2
    }
  ],
  "payments": [
    {
      "method": "credit_card",
      "status": "APPROVED",
      "amountCents": 28359,
      "installments": 3,
      "cardBrand": "master",
      "cardLastFour": "6351",
      "declineCode": null,
      "createdAt": "2026-10-08T12:03:00.000Z"
    },
    {
      "method": "pix",
      "status": "CANCELLED",
      "amountCents": 28359,
      "installments": null,
      "cardBrand": null,
      "cardLastFour": null,
      "declineCode": null,
      "createdAt": "2026-10-08T12:01:00.000Z"
    }
  ]
}
```

`payments` (spec-045, `AdminOrderPaymentDto`) lista todas as cobranças do pedido, da mais nova para a mais antiga: Pix e cada tentativa de cartão. No cartão vêm as parcelas, a bandeira, os últimos 4 dígitos (`null` se o Mercado Pago e a loja não os informaram) e, na recusa, o código do motivo ([pagamentos.md](pagamentos.md#motivo-da-recusa)). No Pix esses campos são `null`. Pedido sem cobrança tem `payments: []`.

O frete segue [frete.md](frete.md): `totalCents = subtotalCents + shippingCents`, e `shipping` traz serviço, prazo em dias úteis e o endereço de entrega. Na retirada, `address` é `null` e `pickupAddress` traz o endereço da loja. Pedidos anteriores à spec-044: `subtotalCents = totalCents`, `shippingCents = 0` e `shipping: null`. A listagem (`AdminOrderListItemDto`) continua só com o total.

### `PATCH /api/admin/orders/:id/status`

```json
{ "status": "SHIPPED" }
```

`200` com o `AdminOrderDetailDto` atualizado. Transições permitidas (`canTransitionOrder`); qualquer outra é `409`:

| De                | Para       | Efeito no estoque da variação                            | Efeito no pagamento                      |
| ----------------- | ---------- | -------------------------------------------------------- | ---------------------------------------- |
| `PENDING_PAYMENT` | `PAID`     | `reserved -= qtd` e `stock -= qtd` (a unidade é vendida) | Pix `PENDING` cancelado antes (abaixo)   |
| `PENDING_PAYMENT` | `CANCELED` | `reserved -= qtd` (volta a ficar disponível)             | Pix `PENDING` cancelado antes (abaixo)   |
| `PAID`            | `SHIPPED`  | nenhum                                                   | nenhum                                   |
| `PAID`            | `CANCELED` | `stock += qtd` (a peça volta ao estoque)                 | **não estorna**: o estorno é feito à mão |

`PAID → CANCELED` devolve a peça ao estoque, mas **não** devolve o dinheiro ao cliente. Enquanto não existir integração de pagamento, o estorno é manual, feito pelo dono fora da loja.

`EXPIRED` só é aplicado pelo job de expiração, nunca pelo painel. A mudança de status e o ajuste de estoque acontecem na mesma transação, com `UPDATE … WHERE status = <de>`: se o job ou outro admin mudou o pedido no meio, a resposta é `409` e nada é alterado.

#### Cancelamento do Pix ao marcar pago ou cancelar ([spec-019](../../specs/019-cancelar-pix-ao-marcar-pago.md))

Saindo de `PENDING_PAYMENT` (para `PAID` ou `CANCELED`), se o pedido tem um Pix `PENDING`, ele é cancelado no Mercado Pago **antes** de o status mudar no banco, fora de qualquer transação (o mesmo `POST /v1/orders/{id}/cancel` do cancelamento na expiração, ver [pagamentos.md](pagamentos.md#cancelamento-do-pix-quando-o-pedido-expira)). O QR antigo deixa de ser pagável e não há cobrança dupla. Pedido sem Pix `PENDING` não chama o Mercado Pago e segue como antes.

| Situação                                                                                                                              | Resposta | O que muda                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------- |
| Mercado Pago confirma o cancelamento, ou recusa porque a order já estava cancelada (`order_already_canceled`; a API consulta a order) | `200`    | cobrança `CANCELLED`, depois a mudança de status e o estoque da tabela acima            |
| Mercado Pago recusa porque a order já foi paga (o cliente pagou naquele instante); a API consulta a order e vê `processed`            | `409`    | a aprovação é aplicada como no webhook: pedido `PAID` pelo Pix, estoque baixado uma vez |
| Falha no cancelamento ou na consulta (rede, tempo esgotado, `5xx`, `429`, cobrança ainda pendente)                                    | `502`    | nada; aviso no log com o id do pedido e do pagamento                                    |
| Pix `PENDING` no banco, mas o Pix está desligado neste ambiente                                                                       | `503`    | nada                                                                                    |
| Outro Pix gerado pelo cliente entre o cancelamento e a gravação                                                                       | `409`    | nada; tentar de novo cancela o novo Pix                                                 |
| Marcar pago com cobrança `REFUNDED` ou `PAYMENT_REVERSED`, mesmo resolvido ([spec-035](../../specs/035-marcar-pago-estornado.md))     | `409`    | nada (cancelar segue livre); o Mercado Pago só é chamado com Pix `PENDING`              |

```json
{ "statusCode": 409, "message": "Este pedido já foi pago pelo Pix.", "error": "Conflict" }
```

```json
{
  "statusCode": 502,
  "message": "Não foi possível cancelar o Pix no Mercado Pago. Tente de novo.",
  "error": "Bad Gateway"
}
```

```json
{
  "statusCode": 503,
  "message": "Este pedido tem um Pix pendente, mas o Pix está desligado neste ambiente: não é possível cancelá-lo no Mercado Pago.",
  "error": "Service Unavailable"
}
```

`PAID → SHIPPED` e `PAID → CANCELED` não chamam o Mercado Pago (não há Pix pendente; estorno é manual).

## Alertas de pagamento ([spec-018](../../specs/018-painel-alertas.md))

Os alertas de `payment_alerts` (tipos e origem em [pagamentos.md](pagamentos.md#alertas)) com o pagamento e o pedido de cada um. Mesmas ações dos pedidos: ver exige `order:read`; resolver e retomar, `order:updateStatus` (OWNER e STAFF). O painel mostra o título e o "o que fazer" de cada tipo pelo mapa `alertGuide` do shared; um tipo sem entrada no mapa cai num texto genérico.

### `GET /api/admin/alerts`

Query: `situacao` (`abertos`, padrão; `resolvidos`; `todos`), `tipo` (opcional, um dos 5 de `paymentAlertTypeSchema`), `pagina` (padrão 1, de 1 a 500), `porPagina` (padrão 20, de 1 a 100). Do mais novo para o mais antigo (`created_at desc`). O número de abertos para o menu é o `total` de `?porPagina=1`.

`GET /api/admin/alerts?situacao=todos&porPagina=1`:

```json
{
  "items": [
    {
      "id": "3c1f…",
      "type": "RECONCILIATION_STOPPED",
      "createdAt": "2026-10-29T15:00:00.000Z",
      "resolvedAt": "2026-10-29T16:10:00.000Z",
      "resolvedBy": "Dono",
      "payment": {
        "id": "b51e…",
        "providerPaymentId": "ORD01JP84C939T20S0P1DN382FQ6K",
        "status": "PENDING",
        "amountCents": 25980
      },
      "order": { "id": "e7a0…", "number": 42, "status": "PENDING_PAYMENT" }
    }
  ],
  "page": 1,
  "perPage": 1,
  "total": 3,
  "totalPages": 3
}
```

`resolvedBy` é o nome do admin que resolveu, ou `null` se o alerta está aberto ou o admin foi removido (`ON DELETE SET NULL`: a data da resolução fica). Nenhum dado do cliente além do que a lista de pedidos já mostra. `payment.providerPaymentId` é o id da order no Mercado Pago, ou `SEM-ORDER-<id da cobrança>` numa cobrança no cartão cuja order a loja ainda não conhece (ver [Cartão sem resposta do Mercado Pago](./pagamentos.md#cartão-sem-resposta-do-mercado-pago)).

### `POST /api/admin/alerts/:id/resolve`

Sem corpo. Marca o alerta como resolvido pelo admin da sessão e devolve `200` com o `AdminAlertDto`. Não muda pagamento, pedido, estoque nem `payments.alert`, e **não** retoma a conciliação.

O `UPDATE … WHERE resolved_at IS NULL` é a garantia contra corrida: de dois resolves simultâneos, um recebe `200` e o outro `409`, com um só autor gravado.

```json
{
  "statusCode": 409,
  "code": "ALERT_ALREADY_RESOLVED",
  "message": "Este alerta já foi marcado como resolvido.",
  "error": "Conflict"
}
```

Não há "reabrir" manual. Um alerta `RECONCILIATION_STOPPED` resolvido volta a abrir sozinho se a conciliação parar de novo no mesmo pagamento (ver [pagamentos.md](pagamentos.md#alertas)).

### `POST /api/admin/alerts/:id/resume-reconciliation`

Sem corpo. Só para alerta `RECONCILIATION_STOPPED` cujo pagamento esteja no teto de falhas (`check_failures >= 8`, `RECONCILIATION_MAX_FAILURES`): zera `check_failures` e `next_check_at`, e mais nada. Não consulta o Mercado Pago, não muda status de pagamento, pedido ou estoque e **não** resolve o alerta. A próxima rodada da conciliação volta a consultar o pagamento, se ele ainda estiver na janela dela (`PENDING` de até 24 h, `APPROVED` de até 7 dias). `200` com o `AdminAlertDto`.

| Situação                                                                             | Resposta | `code`                       |
| ------------------------------------------------------------------------------------ | -------- | ---------------------------- |
| Alerta de outro tipo                                                                 | `409`    | `ALERT_NOT_RESUMABLE`        |
| Pagamento fora do teto (já retomado, ou o Mercado Pago respondeu e zerou o contador) | `409`    | `RECONCILIATION_NOT_STOPPED` |
| Alerta inexistente                                                                   | `404`    | —                            |

O `UPDATE` só pega pagamento ainda no teto, então retomar duas vezes (ou junto com um webhook) zera uma vez só. No teto a conciliação não reivindica o pagamento, então não há consulta em andamento para invalidar.
