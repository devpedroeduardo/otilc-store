import { Module } from '@nestjs/common';
import { ENV, shippingConfig, type Env } from '../config/env';
import {
  MelhorEnvioClient,
  SHIPPING_PROVIDER,
  type CarrierQuoteProvider,
} from './melhor-envio.client';
import { ShippingQuoteCleanupService } from './shipping-quote-cleanup.service';
import { ShippingController } from './shipping.controller';
import { ShippingService } from './shipping.service';
import { CEP_PROVIDER, ViaCepClient, type CepProvider } from './viacep.client';

@Module({
  controllers: [ShippingController],
  providers: [
    {
      // Sem MELHOR_ENVIO_TOKEN, nada de transportadora (null): a cotação traz só as opções locais.
      provide: SHIPPING_PROVIDER,
      inject: [ENV],
      useFactory: (env: Env): CarrierQuoteProvider | null => {
        const carrier = shippingConfig(env).carrier;
        return carrier ? new MelhorEnvioClient(carrier) : null;
      },
    },
    {
      provide: CEP_PROVIDER,
      inject: [ENV],
      useFactory: (env: Env): CepProvider => new ViaCepClient(shippingConfig(env).viaCepUrl),
    },
    ShippingService,
    ShippingQuoteCleanupService,
  ],
  // O checkout confere a cotação antes de reservar o estoque.
  exports: [ShippingService],
})
export class ShippingModule {}
