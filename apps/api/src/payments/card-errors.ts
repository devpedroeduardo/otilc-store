import { HttpException } from '@nestjs/common';
import { cardErrorMessages, cardErrorStatus, type CardErrorCode } from '@otilc/shared';

const errorNames: Record<CardErrorCode, string> = {
  CARD_UNAVAILABLE: 'Service Unavailable',
  ORDER_NOT_PAYABLE: 'Conflict',
  PAYMENT_IN_PROGRESS: 'Conflict',
  CARD_ATTEMPTS_EXCEEDED: 'Conflict',
  INSTALLMENTS_NOT_ALLOWED: 'Bad Request',
};

/** Erro do cartão no formato de `cardErrorResponseSchema` (docs/api/pagamentos.md). */
export function cardError(code: CardErrorCode): HttpException {
  const statusCode = cardErrorStatus[code];
  return new HttpException(
    { statusCode, code, message: cardErrorMessages[code], error: errorNames[code] },
    statusCode,
  );
}
