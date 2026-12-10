'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  brazilianStates,
  cepSchema,
  formatBRL,
  formatCep,
  formatDeliveryDays,
  mergeCartItems,
  type ShippingAddressInput,
  type ShippingOptionDto,
  type ShippingQuoteDto,
} from '@otilc/shared';
import { lookupCep, requestShippingQuote } from '@/lib/shipping';

/** Frete escolhido: o que o checkout precisa para montar o pedido. O preço fica só para exibir. */
export interface ShippingSelection {
  quoteId: string;
  option: ShippingOptionDto;
  /** `null` na retirada. */
  address: ShippingAddressInput | null;
}

type AddressDraft = Omit<ShippingAddressInput, 'cep' | 'complement'> & { complement: string };

const emptyAddress: AddressDraft = {
  street: '',
  number: '',
  complement: '',
  district: '',
  city: '',
  state: '' as AddressDraft['state'],
};

const ADDRESS_FIELDS = [
  ['street', 'Rua', 'street-address'],
  ['number', 'Número', 'off'],
  ['complement', 'Complemento (opcional)', 'address-line2'],
  ['district', 'Bairro', 'address-level3'],
  ['city', 'Cidade', 'address-level2'],
] as const;

type Props = {
  items: { variantId: string; quantity: number }[];
  /** No checkout o frete é obrigatório; sem ele, o componente só mostra as opções (simulação). */
  required?: boolean;
  onChange: (selection: ShippingSelection | null) => void;
  /** Erros de validação do endereço vindos do checkout, por campo. */
  addressErrors?: Partial<Record<keyof AddressDraft | 'cep' | 'option', string>>;
  /** Muda quando o checkout recebe 409 de frete: a cotação em tela não vale mais. */
  resetSignal?: number;
};

export function ShippingPicker({
  items,
  required = true,
  onChange,
  addressErrors = {},
  resetSignal = 0,
}: Props) {
  const [cepInput, setCepInput] = useState('');
  const [quote, setQuote] = useState<ShippingQuoteDto | null>(null);
  const [optionId, setOptionId] = useState<string | null>(null);
  const [address, setAddress] = useState<AddressDraft>(emptyAddress);
  const [loading, setLoading] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [cepNotFound, setCepNotFound] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lastCep = useRef<string | null>(null);

  const merged = useMemo(() => mergeCartItems(items), [items]);
  const cartKey = merged
    .map((i) => `${i.variantId}:${i.quantity}`)
    .sort()
    .join('|');

  // Carrinho mudou depois da cotação: o hash não bate mais, então a cotação some.
  useEffect(() => {
    setQuote(null);
    setOptionId(null);
    lastCep.current = null;
  }, [cartKey]);

  // O checkout recebeu 409 de frete: a cotação venceu ou não serve, recota com o mesmo CEP.
  useEffect(() => {
    if (resetSignal === 0) return;
    setQuote(null);
    setOptionId(null);
    setMessage('O frete precisa ser calculado de novo. Confira o CEP e calcule outra vez.');
  }, [resetSignal]);

  const option = quote?.options.find((o) => o.id === optionId) ?? null;

  useEffect(() => {
    if (!quote || !option) return onChange(null);
    if (option.method === 'pickup')
      return onChange({ quoteId: quote.quoteId, option, address: null });
    onChange({
      quoteId: quote.quoteId,
      option,
      address: {
        cep: quote.cep,
        street: address.street,
        number: address.number,
        complement: address.complement.trim() === '' ? null : address.complement,
        district: address.district,
        city: address.city,
        state: address.state,
      },
    });
    // onChange vem do pai e muda a cada render; a seleção só depende destes valores.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote, option, address]);

  async function calculate() {
    setMessage(null);
    const cep = cepSchema.safeParse(cepInput);
    if (!cep.success) {
      setMessage('Informe um CEP válido, com 8 números.');
      return;
    }
    setLoading(true);
    const result = await requestShippingQuote({ cep: cep.data, items: merged });
    setLoading(false);
    if (result.kind === 'error') {
      setQuote(null);
      setOptionId(null);
      setMessage(
        {
          INVALID: 'Informe um CEP válido, com 8 números.',
          UNAVAILABLE_ITEM:
            'Uma peça do carrinho não está mais disponível. Remova a peça e tente de novo.',
          RATE_LIMITED: 'Muitas tentativas seguidas. Espere um minuto e tente de novo.',
          FAILED: 'Não conseguimos calcular o frete agora. Tente de novo em instantes.',
        }[result.code],
      );
      return;
    }
    setQuote(result.quote);
    // Mantém a escolha se a mesma opção ainda existe (recotação); senão, nenhuma.
    setOptionId((current) => (result.quote.options.some((o) => o.id === current) ? current : null));
    if (lastCep.current !== result.quote.cep) {
      lastCep.current = result.quote.cep;
      setCepNotFound(false);
      setLookingUp(true);
      const found = await lookupCep(result.quote.cep);
      setLookingUp(false);
      if (found?.found) {
        setAddress((a) => ({
          ...a,
          street: found.street ?? a.street,
          district: found.district ?? a.district,
          city: found.city ?? a.city,
          state: found.state ?? a.state,
        }));
      } else {
        setCepNotFound(true);
      }
    }
  }

  const needsAddress = !!option && option.method !== 'pickup';

  return (
    <fieldset className="shipping">
      <legend>Entrega</legend>
      <div className="field">
        <label htmlFor="cep">CEP de entrega</label>
        <div className="copy-row">
          <input
            id="cep"
            name="cep"
            inputMode="numeric"
            autoComplete="postal-code"
            placeholder="00000-000"
            value={cepInput}
            maxLength={9}
            onChange={(e) => setCepInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void calculate();
              }
            }}
            aria-invalid={addressErrors.cep ? true : undefined}
          />
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void calculate()}
            disabled={loading}
          >
            {loading ? 'Calculando…' : 'Calcular frete'}
          </button>
        </div>
        {addressErrors.cep && <span className="error">{addressErrors.cep}</span>}
        {!required && !quote && (
          <span className="hint">Opcional: veja o valor e o prazo antes de finalizar.</span>
        )}
      </div>

      {message && (
        <p className="alert error" role="alert">
          {message}
        </p>
      )}

      {quote?.carrierQuoteFailed && (
        <div className="alert error" role="alert">
          <p style={{ margin: 0 }}>
            Não conseguimos calcular o frete agora. Tente de novo em instantes.
          </p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void calculate()}
            disabled={loading}
          >
            Tentar de novo
          </button>
        </div>
      )}

      {quote && quote.options.length === 0 && !quote.carrierQuoteFailed && (
        <p className="alert error" role="status">
          Ainda não entregamos neste CEP.
        </p>
      )}

      {quote && quote.options.length > 0 && (
        <div role="radiogroup" aria-label="Opções de entrega" className="shipping-options">
          {quote.options.map((o) => (
            <label key={o.id} className={`shipping-option${o.id === optionId ? ' on' : ''}`}>
              <input
                type="radio"
                name="shipping-option"
                value={o.id}
                checked={o.id === optionId}
                onChange={() => setOptionId(o.id)}
              />
              <span className="what">
                <strong>
                  {o.serviceName}
                  {o.carrierName ? ` · ${o.carrierName}` : ''}
                </strong>
                <span className="muted">
                  {formatDeliveryDays(o.deliveryDays)}
                  {o.pickupAddress ? ` · ${o.pickupAddress}` : ''}
                </span>
              </span>
              <span className="price">
                {o.priceCents === 0 ? 'Grátis' : formatBRL(o.priceCents)}
              </span>
            </label>
          ))}
        </div>
      )}
      {addressErrors.option && <span className="error">{addressErrors.option}</span>}

      {needsAddress && quote && (
        <div className="shipping-address">
          <h3>Endereço de entrega</h3>
          {lookingUp && <span className="muted">Buscando o endereço…</span>}
          {cepNotFound && (
            <span className="muted">Não achamos o endereço pelo CEP. Preencha à mão.</span>
          )}
          <p className="muted" style={{ margin: 0 }}>
            CEP {formatCep(quote.cep)}
          </p>
          {ADDRESS_FIELDS.map(([name, label, autoComplete]) => (
            <div className="field" key={name}>
              <label htmlFor={`addr-${name}`}>{label}</label>
              <input
                id={`addr-${name}`}
                value={address[name]}
                autoComplete={autoComplete}
                onChange={(e) => setAddress((a) => ({ ...a, [name]: e.target.value }))}
                aria-invalid={addressErrors[name] ? true : undefined}
              />
              {addressErrors[name] && <span className="error">{addressErrors[name]}</span>}
            </div>
          ))}
          <div className="field">
            <label htmlFor="addr-state">UF</label>
            <select
              id="addr-state"
              value={address.state}
              autoComplete="address-level1"
              onChange={(e) =>
                setAddress((a) => ({ ...a, state: e.target.value as AddressDraft['state'] }))
              }
              aria-invalid={addressErrors.state ? true : undefined}
            >
              <option value="">Escolha</option>
              {brazilianStates.map((uf) => (
                <option key={uf} value={uf}>
                  {uf}
                </option>
              ))}
            </select>
            {addressErrors.state && <span className="error">{addressErrors.state}</span>}
          </div>
        </div>
      )}
    </fieldset>
  );
}
