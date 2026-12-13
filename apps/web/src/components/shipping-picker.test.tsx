// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import type { ShippingQuoteDto } from '@otilc/shared';
import { ShippingPicker, type ShippingSelection } from './shipping-picker';

const mocks = vi.hoisted(() => ({ requestShippingQuote: vi.fn(), lookupCep: vi.fn() }));
vi.mock('@/lib/shipping', () => mocks);

const quote: ShippingQuoteDto = {
  quoteId: '5d0c7a8e-3f1b-4a2c-9d4e-6b7f8a9c0d1e',
  cep: '62010000',
  expiresAt: '2026-12-10T15:30:00.000Z',
  carrierQuoteFailed: false,
  options: [
    {
      id: 'pickup',
      method: 'pickup',
      serviceName: 'Retirada',
      carrierName: null,
      priceCents: 0,
      deliveryDays: 1,
      pickupAddress: 'Rua de Exemplo, 100, Centro, Cidade Exemplo (CE)',
    },
    {
      id: 'carrier:1',
      method: 'carrier',
      serviceName: 'PAC',
      carrierName: 'Correios',
      priceCents: 2379,
      deliveryDays: 9,
      pickupAddress: null,
    },
  ],
};
const items = [{ variantId: 'v1', quantity: 1 }];

async function calculate(cep = '62010-000') {
  fireEvent.change(screen.getByLabelText('CEP de entrega'), { target: { value: cep } });
  fireEvent.click(screen.getByRole('button', { name: 'Calcular frete' }));
}

describe('ShippingPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.lookupCep.mockResolvedValue({
      cep: '62010000',
      found: true,
      street: 'Rua de Exemplo',
      district: 'Centro',
      city: 'Cidade Exemplo',
      state: 'CE',
    });
  });
  afterEach(cleanup);

  it('rejects an invalid CEP without calling the API', async () => {
    render(<ShippingPicker items={items} onChange={vi.fn()} />);
    await calculate('123');
    expect(await screen.findByRole('alert')).toHaveTextContent('Informe um CEP válido');
    expect(mocks.requestShippingQuote).not.toHaveBeenCalled();
  });

  it('shows options, fills the address from the CEP and reports the selection', async () => {
    mocks.requestShippingQuote.mockResolvedValue({ kind: 'quote', quote });
    const onChange = vi.fn<(s: ShippingSelection | null) => void>();
    render(<ShippingPicker items={items} onChange={onChange} />);
    await calculate();
    fireEvent.click(await screen.findByRole('radio', { name: /PAC/ }));
    expect(screen.getByText('até 9 dias úteis')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Rua')).toHaveValue('Rua de Exemplo'));
    expect(screen.getByLabelText('Cidade')).toHaveValue('Cidade Exemplo');
    fireEvent.change(screen.getByLabelText('Número'), { target: { value: '100' } });
    const last = onChange.mock.calls.at(-1)![0]!;
    expect(last.quoteId).toBe(quote.quoteId);
    expect(last.option.id).toBe('carrier:1');
    expect(last.address).toMatchObject({ cep: '62010000', number: '100', state: 'CE' });
  });

  it('asks no address for pickup', async () => {
    mocks.requestShippingQuote.mockResolvedValue({ kind: 'quote', quote });
    const onChange = vi.fn<(s: ShippingSelection | null) => void>();
    render(<ShippingPicker items={items} onChange={onChange} />);
    await calculate();
    fireEvent.click(await screen.findByRole('radio', { name: /Retirada/ }));
    expect(screen.queryByLabelText('Rua')).not.toBeInTheDocument();
    expect(onChange.mock.calls.at(-1)![0]).toMatchObject({ address: null });
  });

  it('lets the customer type the address when the CEP lookup fails', async () => {
    mocks.requestShippingQuote.mockResolvedValue({ kind: 'quote', quote });
    mocks.lookupCep.mockResolvedValue(null);
    render(<ShippingPicker items={items} onChange={vi.fn()} />);
    await calculate();
    fireEvent.click(await screen.findByRole('radio', { name: /PAC/ }));
    expect(await screen.findByText(/Não achamos o endereço pelo CEP/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Rua'), { target: { value: 'Rua Nova' } });
    expect(screen.getByLabelText('Rua')).toHaveValue('Rua Nova');
  });

  it('shows the failure message with a retry button when the carrier quote failed', async () => {
    mocks.requestShippingQuote.mockResolvedValueOnce({
      kind: 'quote',
      quote: { ...quote, carrierQuoteFailed: true, options: [quote.options[0]!] },
    });
    render(<ShippingPicker items={items} onChange={vi.fn()} />);
    await calculate();
    expect(
      await screen.findByText(
        'Não conseguimos calcular o frete agora. Tente de novo em instantes.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Retirada/ })).toBeInTheDocument();
    mocks.requestShippingQuote.mockResolvedValueOnce({ kind: 'quote', quote });
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('radio', { name: /PAC/ })).toBeInTheDocument();
    expect(mocks.requestShippingQuote).toHaveBeenCalledTimes(2);
  });

  it('drops the quote when the cart changes', async () => {
    mocks.requestShippingQuote.mockResolvedValue({ kind: 'quote', quote });
    const { rerender } = render(<ShippingPicker items={items} onChange={vi.fn()} />);
    await calculate();
    await screen.findByRole('radio', { name: /PAC/ });
    rerender(<ShippingPicker items={[{ variantId: 'v1', quantity: 2 }]} onChange={vi.fn()} />);
    await waitFor(() => expect(screen.queryByRole('radio')).not.toBeInTheDocument());
  });
});
