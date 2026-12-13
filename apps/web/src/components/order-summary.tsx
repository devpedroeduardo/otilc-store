import { formatBRL, formatDeliveryDays, type OrderDto } from '@otilc/shared';

/** Subtotal, frete e total do pedido, como a API gravou. Pedido antigo (sem frete) mostra só o total. */
export function OrderSummary({ order }: { order: OrderDto }) {
  const { shipping } = order;
  return (
    <section className="panel order-summary" aria-labelledby="titulo-resumo">
      <h2 id="titulo-resumo">Pedido nº {order.number}</h2>
      <ul className="cart-list" aria-label="Itens do pedido">
        {order.items.map((item) => (
          <li key={item.variantId} className="cart-item">
            <div className="details">
              <span className="name">{item.productName}</span>
              <span className="muted">
                Tamanho {item.size} · {item.quantity} {item.quantity === 1 ? 'unidade' : 'unidades'}
              </span>
            </div>
            <span className="price">{formatBRL(item.unitPriceCents * item.quantity)}</span>
          </li>
        ))}
      </ul>
      <dl className="sums">
        <div className="total-line">
          <dt>Subtotal</dt>
          <dd>{formatBRL(order.subtotalCents)}</dd>
        </div>
        {shipping && (
          <div className="total-line">
            <dt>
              Frete
              <small className="muted">
                {' '}
                {shipping.serviceName}
                {shipping.carrierName ? ` (${shipping.carrierName})` : ''},{' '}
                {formatDeliveryDays(shipping.deliveryDays)}
              </small>
            </dt>
            <dd>{order.shippingCents === 0 ? 'Grátis' : formatBRL(order.shippingCents)}</dd>
          </div>
        )}
        <div className="total-line total">
          <dt>Total</dt>
          <dd>{formatBRL(order.totalCents)}</dd>
        </div>
      </dl>
      {shipping?.method === 'pickup' && shipping.pickupAddress && (
        <p className="muted" style={{ margin: 0 }}>
          Retirada em: {shipping.pickupAddress}
        </p>
      )}
    </section>
  );
}
