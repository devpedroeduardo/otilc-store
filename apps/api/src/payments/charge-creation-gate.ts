import { Injectable } from '@nestjs/common';

/**
 * Teto de criações de cobrança simultâneas por instância (spec-022), somando Pix e cartão. Cada
 * criação segura uma conexão durante a chamada ao Mercado Pago (até 10 s); com 4 do pool de 10,
 * sobram 6 para o resto da API (catálogo, checkout, webhook, painel, consultas e os jobs).
 */
export const PIX_CREATE_CONCURRENCY = 4;
/** Espera máxima, em memória e sem conexão, por uma vaga de criação; depois disso, 503. */
export const PIX_CREATE_WAIT_MS = 5_000;

/**
 * Filas em memória da criação de cobranças, antes do banco. As chamadas do mesmo pedido esperam a
 * anterior terminar, e no máximo `PIX_CREATE_CONCURRENCY` criações por instância seguram conexão
 * ao mesmo tempo. A trava consultiva no banco continua valendo entre instâncias.
 */
@Injectable()
export class ChargeCreationGate {
  /** Última criação de cada pedido nesta instância: as do mesmo pedido entram em fila. */
  private readonly creating = new Map<string, Promise<void>>();
  private readonly slots = new Semaphore(PIX_CREATE_CONCURRENCY);

  /** Roda `fn` na fila do pedido e com uma vaga; sem vaga em `PIX_CREATE_WAIT_MS`, `noSlot()`. */
  run<T>(orderId: string, fn: () => Promise<T>, noSlot: () => Error): Promise<T> {
    const previous = this.creating.get(orderId) ?? Promise.resolve();
    const current = previous.then(async () => {
      if (!(await this.slots.acquire(PIX_CREATE_WAIT_MS))) throw noSlot();
      try {
        return await fn();
      } finally {
        this.slots.release();
      }
    });
    const settled = current.then(
      () => undefined,
      () => undefined,
    );
    this.creating.set(orderId, settled);
    void settled.then(() => {
      if (this.creating.get(orderId) === settled) this.creating.delete(orderId);
    });
    return current;
  }
}

/** Semáforo em memória: até `max` vagas; quem não acha vaga espera na fila até `waitMs`. */
class Semaphore {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly max: number) {}

  /** `true` com a vaga garantida (devolva com `release`); `false` se a espera esgotou. */
  acquire(waitMs: number): Promise<boolean> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const grant = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.queue.splice(this.queue.indexOf(grant), 1);
        resolve(false);
      }, waitMs);
      this.queue.push(grant);
    });
  }

  /** Passa a vaga direto para o próximo da fila, ou a libera. */
  release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}

/** Chave da trava consultiva da criação de cobrança do pedido, a mesma para Pix e cartão. */
export function chargeCreateLockKey(orderId: string): string {
  return `otilc-pix-create:${orderId}`;
}
