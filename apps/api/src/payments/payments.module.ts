import { Module } from '@nestjs/common';
import { brandConfig, ENV, pixConfig, type Env } from '../config/env';
import { CardService } from './card.service';
import { ChargeCreationGate } from './charge-creation-gate';
import { MercadoPagoClient, PIX_PROVIDER, type PixProvider } from './mercadopago.client';
import { MercadoPagoWebhookController } from './mercadopago-webhook.controller';
import { MercadoPagoWebhookService } from './mercadopago-webhook.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentController } from './payment.controller';
import { PaymentTransitionService } from './payment-transition.service';
import { PixController } from './pix.controller';
import { PixService } from './pix.service';

@Module({
  controllers: [PixController, PaymentController, MercadoPagoWebhookController],
  providers: [
    {
      // Sem as variáveis do Mercado Pago, Pix e cartão ficam desligados (null): POST /pix e
      // POST /card respondem 503.
      provide: PIX_PROVIDER,
      inject: [ENV],
      useFactory: (env: Env): PixProvider | null => {
        const config = pixConfig(env);
        return config ? new MercadoPagoClient(config.accessToken, brandConfig(env).name) : null;
      },
    },
    PaymentTransitionService,
    ChargeCreationGate,
    PixService,
    CardService,
    MercadoPagoWebhookService,
    PaymentReconciliationService,
  ],
  // O job de expiração e o painel de pedidos cancelam no Mercado Pago o Pix pendente do pedido.
  exports: [PaymentReconciliationService],
})
export class PaymentsModule {}
