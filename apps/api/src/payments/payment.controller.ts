import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  cardPaymentRequestSchema,
  type CardChargeDto,
  type CardPaymentRequest,
  type PaymentChargeDto,
  type PaymentOptionsDto,
} from '@otilc/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CardService } from './card.service';
import { PixService } from './pix.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Cartão de crédito e consultas de pagamento de qualquer meio (spec-045, docs/api/pagamentos.md).
 * Como no Pix, o id do pedido é a chave de acesso.
 */
@Controller('orders')
export class PaymentController {
  constructor(
    @Inject(CardService) private readonly card: CardService,
    @Inject(PixService) private readonly pix: PixService,
  ) {}

  /** `201` com a cobrança, aprovada, em análise ou recusada. 10 por minuto por IP. */
  @Post(':id/card')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createCard(
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(cardPaymentRequestSchema)) input: CardPaymentRequest,
  ): Promise<CardChargeDto> {
    return this.card.createCharge(id, input);
  }

  @Get(':id/payment')
  latest(@Param('id', uuid) id: string): Promise<PaymentChargeDto> {
    return this.pix.getLatestCharge(id);
  }

  @Get(':id/payment-options')
  options(@Param('id', uuid) id: string): Promise<PaymentOptionsDto> {
    return this.card.options(id);
  }
}
