// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { CartProvider } from './cart-context';
import { Checkout } from './checkout';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const KEY = 'teste:cart:v1';

function renderCheckout() {
  window.localStorage.setItem(
    KEY,
    JSON.stringify([
      {
        variantId: '3b241101-e2bb-4255-8caf-4136c566a962',
        slug: 'camiseta-teste',
        name: 'Camiseta Teste',
        size: 'M',
        priceCents: 5000,
        image: null,
        quantity: 1,
      },
    ]),
  );
  render(
    <CartProvider storageKey={KEY}>
      <Checkout />
    </CartProvider>,
  );
}

const currentStep = () =>
  screen
    .getByRole('list', { name: 'Etapas da compra' })
    .querySelector('[aria-current="step"]')
    ?.textContent?.trim();

describe('Checkout', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('moves the step from cart to data when the person enters a field', async () => {
    renderCheckout();
    const name = await screen.findByLabelText('Nome');
    expect(currentStep()).toBe('Carrinho');
    fireEvent.focusIn(name);
    expect(currentStep()).toBe('Seus dados');
  });

  it('sends the focus to the first field with an error and does not call the API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderCheckout();
    fireEvent.click(await screen.findByRole('button', { name: 'Finalizar pedido' }));
    await waitFor(() => expect(screen.getByLabelText('Nome')).toHaveFocus());
    expect(screen.getByLabelText('Nome')).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the focus to the CEP when only the shipping is missing', async () => {
    renderCheckout();
    fireEvent.change(await screen.findByLabelText('Nome'), { target: { value: 'Ana Souza' } });
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('WhatsApp com DDD'), {
      target: { value: '(85) 99999-0000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar pedido' }));
    await waitFor(() => expect(screen.getByLabelText('CEP de entrega')).toHaveFocus());
  });
});
