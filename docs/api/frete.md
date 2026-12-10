# API de frete e checkout

Contrato da cotação de frete por CEP, da consulta de endereço pelo CEP e da criação de pedido com frete. Decisões na [spec-044](../../specs/044-frete-cep.md).
Schemas e DTOs citados aqui estão em [`packages/shared/src/shipping.ts`](../../packages/shared/src/shipping.ts) e [`packages/shared/src/checkout.ts`](../../packages/shared/src/checkout.ts).

## Regras gerais

- O preço do frete nunca vem do navegador. A API grava cada cotação em `shipping_quotes` e o checkout manda só o id da cotação e o id da opção. O pedido copia preço, serviço e prazo da cotação gravada.
- `totalCents = subtotalCents + shippingCents`, em centavos inteiros, com `CHECK` no banco. O Pix cobra `totalCents` ([pagamentos.md](pagamentos.md)), então o frete entra na cobrança sem mudança no Pix nem na conciliação.
- A criação do pedido não chama nenhum serviço externo. A cotação é conferida no banco antes da transação que reserva o estoque; se ela não servir, a resposta é `409` e nenhum estoque é reservado.
- CEP entra com ou sem hífen (`00010-000` ou `00010000`) e a API devolve sempre os 8 dígitos sem hífen. CEP fora desse formato: `400` com `CEP inválido.`.
- Logs nunca registram o token do Melhor Envio nem o endereço do cliente. Uma falha da cotação gera um aviso com o motivo (tempo esgotado, status HTTP, resposta inválida) e o CEP de destino.
- Campos desconhecidos no corpo são descartados. Erro de validação no formato do `ZodValidationPipe` (`400`, `message: "Dados inválidos."` e a lista `errors`).

### Opções de entrega

| Opção (`id`)                     | `method`  | Quando aparece                                                                                                | Preço                                       | Prazo (`deliveryDays`)                                                                 |
| -------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `pickup`                         | `pickup`  | `SHIPPING_PICKUP_ADDRESS` configurado; qualquer CEP                                                           | `0`                                         | `SHIPPING_PICKUP_DAYS`                                                                 |
| `local`                          | `local`   | `SHIPPING_LOCAL_CEP_RANGES` configurado e o CEP cai numa das faixas                                           | `SHIPPING_LOCAL_PRICE_CENTS`                | `SHIPPING_LOCAL_DAYS`                                                                  |
| `carrier:<id>` (ex. `carrier:1`) | `carrier` | `MELHOR_ENVIO_TOKEN` configurado, serviço listado em `SHIPPING_CARRIER_SERVICES` e cotado sem erro para o CEP | `custom_price` do Melhor Envio (ou `price`) | `custom_delivery_time` do Melhor Envio (ou `delivery_time`) + `SHIPPING_HANDLING_DAYS` |

As opções voltam ordenadas por preço, do menor para o maior (empate: menor prazo primeiro). A loja mostra o prazo como "até N dias úteis" (`formatDeliveryDays`). Nomes exibidos: `Retirada` e `Entrega local` nas opções locais; nas transportadoras, o nome do serviço e da transportadora que o Melhor Envio devolve (ex.: `PAC` e `Correios`).

### Melhor Envio

A cotação usa `POST {MELHOR_ENVIO_API_URL}/api/v2/me/shipment/calculate` ([referência](https://docs.melhorenvio.com.br/reference/calculo-de-fretes-por-produtos)), com os headers `Authorization: Bearer <token>`, `Accept: application/json`, `Content-Type: application/json` e `User-Agent: <MELHOR_ENVIO_USER_AGENT>` (a documentação exige nome da aplicação e e-mail de contato técnico).

- Corpo: `from.postal_code` = `SHIPPING_ORIGIN_CEP`, `to.postal_code` = CEP do cliente, `services` = `SHIPPING_CARRIER_SERVICES` e um item em `products` por variação do carrinho, com as medidas do produto (`width`, `height`, `length` em cm), `weight` em kg (`weightGrams / 1000`), `insurance_value` em reais (preço unitário do banco) e `quantity`. O Melhor Envio monta os volumes e soma o valor segurado de cada item vezes a quantidade, o que dá o subtotal dos produtos.
- Da resposta, a API usa `id`, `name`, `price`, `custom_price`, `delivery_time`, `custom_delivery_time`, `company.name` e `error`. Preço e prazo vêm de `custom_price` e `custom_delivery_time` (com os ajustes do painel do Melhor Envio) quando eles estão na resposta, e de `price` e `delivery_time` quando não estão. `SHIPPING_HANDLING_DAYS` é somado ao prazo nos dois casos. Serviço com `error`, fora de `SHIPPING_CARRIER_SERVICES`, com preço que não seja um valor positivo com até duas casas ou com prazo que não seja inteiro não aparece, e isso vale também para `custom_price` e `custom_delivery_time` quando vêm.
- Tempo limite de 10 s, sem retry. Falha de rede, tempo esgotado, status HTTP de erro ou corpo que não seja uma lista no formato acima é falha do provedor: a cotação volta com as opções locais que valem para o CEP e `carrierQuoteFailed: true`. Não existe tabela de frete de reserva.
- Sem `MELHOR_ENVIO_TOKEN` a API sobe normalmente e não oferece transportadoras (`carrierQuoteFailed: false`).

### Configuração

| Variável                     | Padrão                  | Uso                                                                                                                                                        |
| ---------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MELHOR_ENVIO_TOKEN`         | vazio                   | Token do Melhor Envio. Vazio: sem transportadoras.                                                                                                         |
| `MELHOR_ENVIO_API_URL`       | —                       | Obrigatória com token, sem padrão. Sandbox: `https://sandbox.melhorenvio.com.br`; produção: `https://melhorenvio.com.br`. Em produção precisa ser `https`. |
| `MELHOR_ENVIO_USER_AGENT`    | —                       | Obrigatória com token. Nome da loja e e-mail de contato técnico, ex.: `Loja Exemplo (frete@example.com)`.                                                  |
| `SHIPPING_ORIGIN_CEP`        | —                       | Obrigatória com token. CEP de onde a loja posta.                                                                                                           |
| `SHIPPING_CARRIER_SERVICES`  | `1,2,3`                 | Ids dos serviços do Melhor Envio aceitos (1 PAC, 2 SEDEX, 3 Jadlog .Package).                                                                              |
| `SHIPPING_HANDLING_DAYS`     | `2`                     | Dias úteis de preparo somados ao prazo da transportadora.                                                                                                  |
| `SHIPPING_PICKUP_ADDRESS`    | vazio                   | Endereço de retirada, como deve aparecer para o cliente. Vazio: sem retirada.                                                                              |
| `SHIPPING_PICKUP_DAYS`       | `1`                     | Prazo da retirada em dias úteis.                                                                                                                           |
| `SHIPPING_LOCAL_CEP_RANGES`  | vazio                   | Faixas de CEP da entrega local, `inicio-fim` separadas por vírgula (ex.: `00000000-00999999`). Vazio: sem entrega local.                                   |
| `SHIPPING_LOCAL_PRICE_CENTS` | —                       | Obrigatória com faixas. Preço da entrega local em centavos.                                                                                                |
| `SHIPPING_LOCAL_DAYS`        | —                       | Obrigatória com faixas. Prazo da entrega local em dias úteis.                                                                                              |
| `VIACEP_API_URL`             | `https://viacep.com.br` | Base do ViaCEP. Em produção precisa ser `https`.                                                                                                           |

A API não sobe com uma configuração incompleta (token sem `MELHOR_ENVIO_API_URL`, sem `SHIPPING_ORIGIN_CEP` ou sem `MELHOR_ENVIO_USER_AGENT`, faixas sem preço ou prazo, faixa com início maior que o fim). Os valores acima são exemplos; os reais ficam no `.env` de cada loja.

## Endpoints

| Método | Rota                     | Corpo / parâmetro                | Sucesso                  | Erros              |
| ------ | ------------------------ | -------------------------------- | ------------------------ | ------------------ |
| `POST` | `/api/shipping/quotes`   | `shippingQuoteRequestSchema`     | `201` `ShippingQuoteDto` | 400, 422, 429      |
| `GET`  | `/api/shipping/cep/:cep` | `:cep` no formato de `cepSchema` | `200` `CepLookupDto`     | 400, 429           |
| `POST` | `/api/orders`            | `checkoutSchema`                 | `201` `OrderDto`         | 400, 409, 422, 429 |
| `GET`  | `/api/orders/:id`        | `:id` UUID                       | `200` `OrderDto`         | 400, 404, 429      |

Limites por IP: 20 cotações por minuto, 20 consultas de CEP por minuto e 10 pedidos por minuto; as demais rotas seguem o limite global de 120 por minuto.

### `POST /api/shipping/quotes` — cotação

```json
{ "cep": "00010-000", "items": [{ "variantId": "9a2d…", "quantity": 2 }] }
```

Os itens têm as mesmas regras do checkout (1 a 30 linhas, quantidade de 1 a 10); itens repetidos são somados. Preço, peso e medidas vêm do banco. Variação inexistente ou de produto que não está `ACTIVE`: `422` com `Um dos produtos do carrinho não está mais disponível.`. O estoque não é conferido nem reservado aqui.

`201`:

```json
{
  "quoteId": "5d0c7a8e-3f1b-4a2c-9d4e-6b7f8a9c0d1e",
  "cep": "00010000",
  "expiresAt": "2026-12-10T15:30:00.000Z",
  "options": [
    {
      "id": "pickup",
      "method": "pickup",
      "serviceName": "Retirada",
      "carrierName": null,
      "priceCents": 0,
      "deliveryDays": 1,
      "pickupAddress": "Rua de Exemplo, 100, Centro, Cidade Exemplo (CE)"
    },
    {
      "id": "local",
      "method": "local",
      "serviceName": "Entrega local",
      "carrierName": null,
      "priceCents": 1000,
      "deliveryDays": 2,
      "pickupAddress": null
    },
    {
      "id": "carrier:1",
      "method": "carrier",
      "serviceName": "PAC",
      "carrierName": "Correios",
      "priceCents": 2379,
      "deliveryDays": 9,
      "pickupAddress": null
    }
  ],
  "carrierQuoteFailed": false
}
```

A cotação vale 30 minutos (`expiresAt`) e fica gravada com o CEP, as opções e o hash do carrinho (SHA-256 das linhas `variantId:quantidade`, somadas e ordenadas por `variantId`). A mesma cotação serve para mais de uma tentativa de pedido enquanto não vencer. `options` pode vir vazia: nenhuma opção local configurada para o CEP e nenhuma transportadora disponível. Nesse caso o checkout não tem o que escolher.

Com `carrierQuoteFailed: true`, a loja mostra "Não conseguimos calcular o frete agora. Tente de novo em instantes." e um botão que pede uma cotação nova.

### `GET /api/shipping/cep/:cep` — endereço pelo CEP

Consulta o ViaCEP (`GET {VIACEP_API_URL}/ws/<cep>/json/`, tempo limite de 10 s, sem retry) para preencher o formulário de endereço. O navegador não fala com o ViaCEP.

```json
{
  "cep": "00010000",
  "found": true,
  "street": "Rua de Exemplo",
  "district": "Centro",
  "city": "Cidade Exemplo",
  "state": "CE"
}
```

CEP inexistente (o ViaCEP devolve `erro`), falha do ViaCEP ou resposta inválida: `200` com `found: false` e os quatro campos `null`, e o cliente digita o endereço. Campo vazio no ViaCEP (cidades com CEP único não têm rua nem bairro) volta como `null`. CEP mal formado: `400`.

### `POST /api/orders` — cria o pedido

```json
{
  "items": [{ "variantId": "9a2d…", "quantity": 2 }],
  "customer": { "name": "Ana Souza", "email": "ana@example.com", "phone": "+5585999990000" },
  "shipping": {
    "quoteId": "5d0c7a8e-3f1b-4a2c-9d4e-6b7f8a9c0d1e",
    "optionId": "carrier:1",
    "address": {
      "cep": "00010-000",
      "street": "Rua de Exemplo",
      "number": "100",
      "complement": "Apto 2",
      "district": "Centro",
      "city": "Cidade Exemplo",
      "state": "CE"
    }
  }
}
```

- `shipping` é obrigatório. `optionId` precisa ser `pickup`, `local` ou `carrier:<número>`; outro formato é `400`.
- `address` é obrigatório fora da retirada (`400` com `Informe o endereço de entrega.` no campo `shipping.address`). Na retirada ele é ignorado e o pedido não guarda endereço de entrega. `complement` é opcional; `state` é uma das 27 UFs.
- Preço, total ou frete no corpo são descartados pelo schema.

Antes de reservar o estoque, a API confere a cotação. Qualquer falha aqui é `409` com `code` (`shippingErrorResponseSchema`), nada é gravado e a loja recota:

| `code`                        | Quando                                                                                   | `message` (`shippingErrorMessages`)                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `SHIPPING_QUOTE_EXPIRED`      | Cotação inexistente ou com `expiresAt` no passado                                        | A cotação do frete venceu. Calcule o frete de novo.                            |
| `SHIPPING_QUOTE_MISMATCH`     | Itens do pedido com hash diferente do da cotação, ou CEP do endereço diferente do cotado | O carrinho ou o CEP mudou depois da cotação do frete. Calcule o frete de novo. |
| `SHIPPING_OPTION_UNAVAILABLE` | `optionId` não está entre as opções da cotação                                           | A opção de frete escolhida não está disponível. Calcule o frete de novo.       |

```json
{
  "statusCode": 409,
  "code": "SHIPPING_QUOTE_MISMATCH",
  "message": "O carrinho ou o CEP mudou depois da cotação do frete. Calcule o frete de novo.",
  "error": "Conflict"
}
```

Depois disso, a criação segue como antes: na mesma transação, confere os produtos (`422` se algum não está mais `ACTIVE`), reserva o estoque com `UPDATE` condicional (`409` sem `code` se faltar estoque) e grava o pedido com subtotal, frete, total e os dados copiados da opção.

`201` com o `OrderDto`:

```json
{
  "id": "e7a0…",
  "number": 42,
  "status": "PENDING_PAYMENT",
  "subtotalCents": 25980,
  "shippingCents": 2379,
  "totalCents": 28359,
  "shipping": {
    "method": "carrier",
    "serviceName": "PAC",
    "carrierName": "Correios",
    "deliveryDays": 9,
    "pickupAddress": null
  },
  "expiresAt": "2026-12-10T15:30:00.000Z",
  "items": [
    {
      "variantId": "9a2d…",
      "productName": "Camiseta Veja Além",
      "size": "P",
      "unitPriceCents": 12990,
      "quantity": 2
    }
  ]
}
```

### `GET /api/orders/:id`

Mesmo `OrderDto` da criação. O id é um UUID aleatório que só quem criou o pedido conhece. Por isso a resposta não traz o endereço de entrega, que só aparece no painel ([admin.md](admin.md)). Na retirada, `shipping.pickupAddress` traz o endereço da loja.

Pedidos criados antes da spec-044 têm `subtotalCents = totalCents`, `shippingCents = 0` e `shipping: null`.
