import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { pixChargeSchema } from '@otilc/shared';
import { Flow } from '@/components/flow';
import { PageTransition } from '@/components/view-transition';
import { PedidoPix } from '@/components/pedido-pix';
import { OrderSummary } from '@/components/order-summary';
import { getOrder } from '@/lib/api';

export const metadata: Metadata = { title: 'Pagamento do pedido' };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Mesmo uuid do contrato: id malformado nem chega à API.
  if (!pixChargeSchema.shape.orderId.safeParse(id).success) notFound();
  const order = await getOrder(id);

  return (
    <PageTransition>
      <div className="wrap">
        <Flow current={2} />
        <h1 className="page-title">Pagamento do pedido</h1>
        {order && <OrderSummary order={order} />}
        <PedidoPix orderId={id} />
      </div>
    </PageTransition>
  );
}
