// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import type { PixChargeDto } from '@otilc/shared';
import { OrderPayment } from './order-payment';

const api = vi.hoisted(() => ({ createPixCharge: vi.fn(), getPixCharge: vi.fn() }));
vi.mock('@/lib/api', () => api);

const ORDER_ID = '3b241101-e2bb-4255-8caf-4136c566a962';
const charge: PixChargeDto = {
  orderId: ORDER_ID,
  orderStatus: 'PENDING_PAYMENT',
  status: 'PENDING',
  amountCents: 5000,
  qrCode: '000201teste',
  qrCodeBase64: 'AAAA',
  expiresAt: '2099-01-01T00:00:00.000Z',
};
const paidCharge: PixChargeDto = { ...charge, orderStatus: 'PAID', status: 'APPROVED' };

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const steps = () => {
  const list = screen.getByRole('list', { name: 'Etapas da compra' });
  return {
    done: list.querySelectorAll('.done').length,
    current: list.querySelector('[aria-current="step"]')?.textContent ?? null,
  };
};

describe('OrderPayment', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('keeps the payment step as the current one while the Pix is pending', async () => {
    api.createPixCharge.mockResolvedValue({ kind: 'charge', charge });
    render(<OrderPayment orderId={ORDER_ID} paid={false} liveEye />);
    await screen.findByRole('heading', { name: 'Aguardando pagamento' });
    expect(heading()).toBe('Pagamento do pedido');
    expect(steps()).toEqual({ done: 2, current: 'Pagamento Pix' });
  });

  it('completes the steps and changes the title when the payment is confirmed', async () => {
    api.createPixCharge.mockResolvedValue({ kind: 'charge', charge: paidCharge });
    const { container } = render(<OrderPayment orderId={ORDER_ID} paid={false} liveEye />);
    await screen.findByRole('heading', { name: 'Pagamento confirmado' });
    await waitFor(() => expect(heading()).toBe('Pedido pago'));
    expect(steps()).toEqual({ done: 3, current: null });
    expect(container.querySelector('.live-eye-paid')).not.toBeNull();
  });

  it('opens with the paid title when the server already knows, and no eye in the other brand', async () => {
    api.createPixCharge.mockResolvedValue({ kind: 'charge', charge: paidCharge });
    const { container } = render(<OrderPayment orderId={ORDER_ID} paid liveEye={false} />);
    expect(heading()).toBe('Pedido pago');
    await screen.findByRole('heading', { name: 'Pagamento confirmado' });
    expect(container.querySelector('.live-eye')).toBeNull();
  });
});
