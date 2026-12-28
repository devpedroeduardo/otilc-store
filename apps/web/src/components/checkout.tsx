'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startTransition, useState } from 'react';
import {
  checkoutSchema,
  formatBRL,
  formatDeliveryDays,
  shippingErrorCodeSchema,
  type OrderDto,
} from '@otilc/shared';
import { useCart } from './cart-context';
import { Flow } from './flow';
import { ShippingPicker, type ShippingSelection } from './shipping-picker';
import { ViewTransition } from './view-transition';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3333';

type FieldErrors = Partial<Record<'name' | 'email' | 'phone', string>>;
type ShippingErrors = Partial<
  Record<'cep' | 'option' | 'street' | 'number' | 'district' | 'city' | 'state', string>
>;

/** `eyeSrc` só vem quando a marca liga o olho vivo; sem ele, o estado vazio fica sem imagem. */
export function Checkout({ eyeSrc }: { eyeSrc?: string }) {
  const router = useRouter();
  const { lines, subtotalCents, remove, clear, ready } = useCart();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [shipping, setShipping] = useState<ShippingSelection | null>(null);
  const [shippingErrors, setShippingErrors] = useState<ShippingErrors>({});
  const [shippingReset, setShippingReset] = useState(0);
  // Etapa mostrada: a pessoa sai do carrinho quando entra em qualquer campo dos dados.
  const [step, setStep] = useState(0);

  if (order) {
    return (
      <div className="empty-state" role="status">
        <span className="waiting">
          <span className="spinner" aria-hidden="true" />
          Pedido nº {order.number} criado. Levando você ao pagamento…
        </span>
      </div>
    );
  }

  if (!ready)
    return (
      <div className="cart" aria-busy="true">
        <div className="skeleton" style={{ height: 260 }} />
        <div className="skeleton" style={{ height: 420 }} />
        <span className="sr-only">Carregando o carrinho…</span>
      </div>
    );

  if (lines.length === 0) {
    return (
      <div className="empty-state">
        {eyeSrc && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="brand-eye-static" src={eyeSrc} alt="" width={900} height={712} />
        )}
        <h2>Seu carrinho está vazio</h2>
        <p>As peças são únicas. Quando uma te chamar a atenção, ela vem para cá.</p>
        <Link href="/#pecas" className="btn btn-solid">
          Ver as peças
        </Link>
      </div>
    );
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage(null);
    const formElement = e.currentTarget;
    const form = new FormData(formElement);
    const input = {
      items: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
      customer: {
        name: String(form.get('name') ?? ''),
        email: String(form.get('email') ?? ''),
        phone: String(form.get('phone') ?? '').replace(/[^\d+]/g, ''),
      },
      // Só a referência da cotação e o endereço: o preço do frete a API tira da cotação gravada.
      shipping: shipping
        ? { quoteId: shipping.quoteId, optionId: shipping.option.id, address: shipping.address }
        : { quoteId: '', optionId: '', address: null },
    };

    // Mesma validação da API (pacote @otilc/shared): o erro aparece antes de enviar.
    const parsed = checkoutSchema.safeParse(input);
    if (!parsed.success) {
      const next: FieldErrors = {};
      const nextShipping: ShippingErrors = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'customer') {
          const field = issue.path[1] as keyof FieldErrors;
          if (field && !next[field]) next[field] = issue.message;
        } else if (issue.path[0] === 'shipping') {
          const key = issue.path[1] === 'address' ? issue.path[2] : 'option';
          const field = (key ?? 'option') as keyof ShippingErrors;
          if (!nextShipping[field]) {
            nextShipping[field] =
              issue.path[1] === 'address' || shipping
                ? issue.message
                : 'Calcule o frete e escolha uma opção de entrega.';
          }
        }
      }
      setErrors(next);
      setShippingErrors(nextShipping);
      // O Finalizar pode estar longe do campo com erro: o foco leva a pessoa até ele.
      requestAnimationFrame(() => {
        const invalid = formElement.querySelector<HTMLElement>('[aria-invalid="true"]');
        (invalid ?? formElement.querySelector<HTMLElement>('#cep'))?.focus();
      });
      return;
    }
    setErrors({});
    setShippingErrors({});
    setSending(true);
    try {
      const res = await fetch(`${API_URL}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 201) {
        const created = body as OrderDto;
        setOrder(created);
        clear();
        router.push(`/pedido/${created.id}`);
      } else if (res.status === 409 && shippingErrorCodeSchema.safeParse(body.code).success) {
        // Cotação vencida ou que não bate mais com o carrinho: a tela recota.
        setShippingReset((n) => n + 1);
        setMessage(body.message ?? 'O frete precisa ser calculado de novo.');
      } else if (res.status === 409 || res.status === 422) {
        setMessage(
          `${body.message ?? 'Uma peça do carrinho não está mais disponível.'} Remova a peça e tente de novo.`,
        );
      } else if (res.status === 429) {
        setMessage('Muitas tentativas seguidas. Espere um minuto e tente de novo.');
      } else {
        setMessage('Não foi possível criar o pedido agora. Tente de novo em instantes.');
      }
    } catch {
      setMessage('Sem conexão com a loja. Verifique a internet e tente de novo.');
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <Flow current={step} />
      <form className="cart" onSubmit={onSubmit} noValidate>
        <section className="cart-items" aria-label="Peças do carrinho">
          <ul className="cart-list" aria-label="Itens no carrinho">
            {lines.map((l) => (
              <ViewTransition key={l.variantId} exit="row-out" update="row-move" default="none">
                <li className="cart-item">
                  <span className={`thumb${l.image ? '' : ' no-photo'}`}>
                    {l.image && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={l.image}
                        alt=""
                        width={88}
                        height={110}
                        onError={(e) => e.currentTarget.parentElement?.classList.add('no-photo')}
                      />
                    )}
                  </span>
                  <div className="details">
                    <Link href={`/produto/${l.slug}`} className="name">
                      {l.name}
                    </Link>
                    <span className="muted">Tamanho {l.size}</span>
                    <button
                      type="button"
                      className="link-btn"
                      aria-label={`Remover ${l.name}`}
                      onClick={() => startTransition(() => remove(l.variantId))}
                    >
                      Remover
                    </button>
                  </div>
                  <span className="price">{formatBRL(l.priceCents * l.quantity)}</span>
                </li>
              </ViewTransition>
            ))}
          </ul>
        </section>

        <div className="checkout-data" onFocusCapture={() => setStep(1)}>
          <fieldset className="form-block">
            <legend className="block-title">Seus dados</legend>
            <p className="lead">Usamos só para identificar o pedido e falar com você sobre ele.</p>
            {(
              [
                ['name', 'Nome', 'text', 'name'],
                ['email', 'E-mail', 'email', 'email'],
                ['phone', 'WhatsApp com DDD', 'tel', 'tel'],
              ] as const
            ).map(([name, label, type, autoComplete]) => (
              <div className="field" key={name}>
                <label htmlFor={name}>{label}</label>
                <input
                  id={name}
                  name={name}
                  type={type}
                  autoComplete={autoComplete}
                  required
                  aria-invalid={errors[name] ? true : undefined}
                  aria-describedby={errors[name] ? `${name}-erro` : undefined}
                />
                {errors[name] && (
                  <span id={`${name}-erro`} className="error">
                    {errors[name]}
                  </span>
                )}
              </div>
            ))}
          </fieldset>

          <ShippingPicker
            items={lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity }))}
            onChange={setShipping}
            addressErrors={shippingErrors}
            resetSignal={shippingReset}
          />
        </div>

        <div className="checkout-total">
          <dl className="sums">
            <div className="total-line">
              <dt>Subtotal</dt>
              <dd>{formatBRL(subtotalCents)}</dd>
            </div>
            <div className="total-line">
              <dt>
                Frete
                {shipping && (
                  <small>
                    {shipping.option.serviceName},{' '}
                    {formatDeliveryDays(shipping.option.deliveryDays)}
                  </small>
                )}
              </dt>
              <dd>
                {shipping
                  ? shipping.option.priceCents === 0
                    ? 'Grátis'
                    : formatBRL(shipping.option.priceCents)
                  : 'a calcular'}
              </dd>
            </div>
            <div className="total-line total">
              <dt>Total</dt>
              <dd>{formatBRL(subtotalCents + (shipping?.option.priceCents ?? 0))}</dd>
            </div>
          </dl>

          {message && (
            <p className="alert error" role="alert">
              {message}
            </p>
          )}

          <button type="submit" className="btn btn-solid btn-block" disabled={sending}>
            {sending ? 'Criando pedido…' : 'Finalizar pedido'}
          </button>
          <p className="fine">
            Ao finalizar, as peças ficam reservadas para você por 30 minutos enquanto o Pix não é
            pago. Depois disso voltam para a loja.
          </p>
          <p className="fine">
            O valor final é confirmado pela loja ao criar o pedido. Pagamento por Pix, processado
            pelo Mercado Pago.
          </p>
        </div>
      </form>
    </>
  );
}
