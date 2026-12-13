import { cardDeclineCodeSchema, type CardChargeDto, type OrderStatus } from '@otilc/shared';
import type { payments } from '../db/schema';

type PaymentRow = typeof payments.$inferSelect;

/**
 * Cobrança no cartão como o contrato a mostra. `challengeUrl` só existe na resposta do `POST /card`
 * (não é gravada). Parcelas e bandeira são obrigatórias no cartão pelo CHECK do banco.
 */
export function toCardDto(
  payment: PaymentRow,
  order: { status: OrderStatus; expiresAt: Date },
  challengeUrl: string | null,
): CardChargeDto {
  const declineCode = cardDeclineCodeSchema.safeParse(payment.declineCode);
  return {
    method: 'credit_card',
    orderId: payment.orderId,
    orderStatus: order.status,
    status: payment.status,
    amountCents: payment.amountCents,
    installments: payment.installments ?? 1,
    cardBrand: payment.cardBrand ?? '',
    cardLastFour: payment.cardLastFour,
    declineCode: payment.status === 'REJECTED' && declineCode.success ? declineCode.data : null,
    challengeUrl: payment.status === 'PENDING' ? challengeUrl : null,
    expiresAt: order.expiresAt.toISOString(),
  };
}
