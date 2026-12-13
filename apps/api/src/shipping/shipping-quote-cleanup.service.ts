import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { jobFailed, runJob } from '../observability/job-context';
import { skipIfRunning } from '../payments/skip-if-running';
import { ShippingService } from './shipping.service';

/** A cada hora, apaga as cotações de frete vencidas há mais de um dia. */
@Injectable()
export class ShippingQuoteCleanupService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ShippingQuoteCleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(ShippingService) private readonly shipping: ShippingService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    if (this.env.NODE_ENV === 'test') return;
    const tick = skipIfRunning(() => this.shipping.deleteExpired(), jobFailed(this.logger));
    this.timer = setInterval(() => void runJob('shipping-quote-cleanup', tick), 60 * 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
