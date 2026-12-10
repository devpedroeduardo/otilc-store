import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  cepSchema,
  shippingQuoteRequestSchema,
  type CepLookupDto,
  type ShippingQuoteDto,
  type ShippingQuoteRequest,
} from '@otilc/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ShippingService } from './shipping.service';

@Controller('shipping')
export class ShippingController {
  constructor(@Inject(ShippingService) private readonly shipping: ShippingService) {}

  /** Limite próprio: cada cotação pode chamar o Melhor Envio e grava uma linha. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('quotes')
  @HttpCode(201)
  quote(
    @Body(new ZodValidationPipe(shippingQuoteRequestSchema)) input: ShippingQuoteRequest,
  ): Promise<ShippingQuoteDto> {
    return this.shipping.createQuote(input);
  }

  /** Limite próprio: cada consulta chama o ViaCEP, que bloqueia uso em massa. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('cep/:cep')
  lookup(@Param('cep', new ZodValidationPipe(cepSchema)) cep: string): Promise<CepLookupDto> {
    return this.shipping.lookupCep(cep);
  }
}
