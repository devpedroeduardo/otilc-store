import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ErrorPage from './error';
import GlobalError from './global-error';

vi.mock('@/lib/report-error', () => ({ reportError: vi.fn() }));
vi.mock('./globals.css', () => ({}));

afterEach(cleanup);

const error = Object.assign(new Error('SELECT * FROM users falhou em ana@example.com'), {
  digest: 'd1',
});

describe.each([
  ['error.tsx', ErrorPage],
  ['global-error.tsx', GlobalError],
])('%s', (_name, Screen) => {
  it('mostra mensagem curta em pt-BR sem detalhe técnico', () => {
    const { container } = render(<Screen error={error} reset={() => {}} />);
    expect(screen.getByText('Algo deu errado')).toBeTruthy();
    expect(container.textContent).not.toContain('SELECT');
    expect(container.textContent).not.toContain('ana@example.com');
    expect(container.textContent).not.toContain('d1');
  });

  it('o botão tenta de novo', () => {
    const reset = vi.fn();
    render(<Screen error={error} reset={reset} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
