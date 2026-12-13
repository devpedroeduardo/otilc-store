import { HttpException } from '@nestjs/common';
import { shippingErrorMessages, type ShippingErrorCode } from '@otilc/shared';

/** `409` de frete no formato de `shippingErrorResponseSchema` (docs/api/frete.md). */
export function shippingError(code: ShippingErrorCode): HttpException {
  return new HttpException(
    { statusCode: 409, code, message: shippingErrorMessages[code], error: 'Conflict' },
    409,
  );
}
