import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import { AdminAuthModule } from './admin-auth/admin-auth.module';
import { AdminCatalogModule } from './admin-catalog/admin-catalog.module';
import { AdminAlertsModule } from './admin-alerts/admin-alerts.module';
import { AdminOrdersModule } from './admin-orders/admin-orders.module';
import { CatalogModule } from './catalog/catalog.module';
import { ENV, type Env } from './config/env';
import { DatabaseModule } from './db/database.module';
import { EmailModule } from './email/email.module';
import { HealthController } from './health/health.controller';
import { loggerParams } from './observability/logger';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { ShippingModule } from './shipping/shipping.module';

@Module({})
export class AppModule {
  /** `logStream` só nos testes que capturam o log (spec-040). */
  static register(env: Env, logStream?: DestinationStream): DynamicModule {
    return {
      module: AppModule,
      imports: [
        {
          module: class EnvModule {},
          global: true,
          providers: [{ provide: ENV, useValue: env }],
          exports: [ENV],
        },
        LoggerModule.forRoot(loggerParams(env, logStream)),
        // Limite geral por IP: 120 requisições por minuto.
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
        DatabaseModule,
        EmailModule,
        CatalogModule,
        OrdersModule,
        AdminAuthModule,
        AdminCatalogModule,
        AdminOrdersModule,
        AdminAlertsModule,
        PaymentsModule,
        ShippingModule,
      ],
      controllers: [HealthController],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    };
  }
}
