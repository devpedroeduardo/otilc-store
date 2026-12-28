import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { pixChargeSchema } from '@otilc/shared';
import { PageTransition } from '@/components/view-transition';
import { OrderPayment } from '@/components/order-payment';
import { OrderSummary } from '@/components/order-summary';
import { getOrder } from '@/lib/api';
import { getBrand } from '@/lib/brand';
import '../../compra.css';

export const metadata: Metadata = { title: 'Seu pedido' };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Mesmo uuid do contrato: id malformado nem chega à API.
  if (!pixChargeSchema.shape.orderId.safeParse(id).success) notFound();
  const order = await getOrder(id);
  const paid = order?.status === 'PAID' || order?.status === 'SHIPPED';

  return (
    <PageTransition>
      <div className="wrap">
        <OrderPayment orderId={id} paid={paid} liveEye={getBrand().features.liveEye} />
        {order && <OrderSummary order={order} />}
      </div>
    </PageTransition>
  );
}
