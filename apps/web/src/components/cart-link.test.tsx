// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { CartProvider, useCart, type CartLine } from './cart-context';
import { CartLink } from './cart-link';
import { PIECE_ADDED_EVENT } from './eye-seen';

const KEY = 'teste:cart:v1';
const line: Omit<CartLine, 'quantity'> = {
  variantId: 'v1',
  slug: 'camiseta-teste',
  name: 'Camiseta Teste',
  size: 'M',
  priceCents: 5000,
  image: null,
};

function Buttons() {
  const { add, remove } = useCart();
  return (
    <>
      <button onClick={() => add(line)}>adicionar</button>
      <button onClick={() => remove(line.variantId)}>remover</button>
    </>
  );
}

function renderLink() {
  render(
    <CartProvider storageKey={KEY}>
      <CartLink />
      <Buttons />
    </CartProvider>,
  );
}

describe('CartLink', () => {
  const onAdded = vi.fn();
  beforeEach(() => {
    onAdded.mockClear();
    window.localStorage.clear();
    window.addEventListener(PIECE_ADDED_EVENT, onAdded);
  });
  afterEach(() => {
    window.removeEventListener(PIECE_ADDED_EVENT, onAdded);
    cleanup();
  });

  it('tells the header eye when a piece enters the cart, and only then', async () => {
    renderLink();
    fireEvent.click(screen.getByText('adicionar'));
    expect(await screen.findByRole('link', { name: 'Carrinho, 1 item(ns)' })).toBeInTheDocument();
    expect(onAdded).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('remover'));
    expect(await screen.findByRole('link', { name: 'Carrinho, 0 item(ns)' })).toBeInTheDocument();
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the page loads with a saved cart', async () => {
    window.localStorage.setItem(KEY, JSON.stringify([{ ...line, quantity: 1 }]));
    renderLink();
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Carrinho, 1 item(ns)' })).toBeInTheDocument(),
    );
    expect(onAdded).not.toHaveBeenCalled();
  });
});
