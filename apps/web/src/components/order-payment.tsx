'use client';

import { useCallback, useState } from 'react';
import { Flow } from './flow';
import { PedidoPix } from './pedido-pix';

/**
 * Título, etapas e pagamento do pedido. `paid` vem do servidor, então um pedido já pago nasce com o
 * título certo; quando a confirmação chega com a página aberta, o título e a etapa mudam junto.
 */
export function OrderPayment({
  orderId,
  paid: initiallyPaid,
  liveEye,
}: {
  orderId: string;
  paid: boolean;
  liveEye: boolean;
}) {
  const [paid, setPaid] = useState(initiallyPaid);
  const onPaid = useCallback(() => setPaid(true), []);
  return (
    <>
      <h1 className="page-title">{paid ? 'Pedido pago' : 'Pagamento do pedido'}</h1>
      <Flow current={paid ? 3 : 2} />
      <PedidoPix orderId={orderId} liveEye={liveEye} onPaid={onPaid} />
    </>
  );
}
