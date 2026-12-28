// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { Condition } from './condition';

describe('Condition', () => {
  afterEach(cleanup);

  it('informs the grade in text and passes it to the CSS ring', () => {
    render(<Condition value={9.8} />);
    const badge = screen.getByRole('img', { name: 'Condição 9,8 de 10' });
    expect(badge).toHaveTextContent('9,8/10');
    expect(badge.style.getPropertyValue('--cond')).toBe('9.8');
  });

  it.each([
    [0, null],
    [6, '8.4 1.6 8.4 1.6 8.4 1.6 8.4 1.6 8.4 1.6 8.4 100'],
    [7.5, '8.4 1.6 8.4 1.6 8.4 1.6 8.4 1.6 8.4 1.6 8.4 1.6 8.4 1.6 4.2 100'],
  ])('lights one tick of the iris per point (%s)', (value, dashes) => {
    const { container } = render(<Condition value={value} large />);
    const lit = container.querySelector('.cond-eye .on');
    expect(lit?.getAttribute('stroke-dasharray') ?? null).toBe(dashes);
  });

  it('shows NOVO when there is no grade', () => {
    render(<Condition value={null} />);
    expect(screen.getByText('NOVO')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });
});
