import { describe, expect, it } from 'vitest';
import { resolveRequestId, validRequestId } from './correlation';

describe('id de correlação', () => {
  it('aceita ids dentro da regex da API', () => {
    expect(validRequestId('abc-123_X.y')).toBe('abc-123_X.y');
    expect(validRequestId('a'.repeat(128))).toHaveLength(128);
  });

  it('recusa quebra de linha, vazio e mais de 128 caracteres', () => {
    expect(validRequestId('abc\n')).toBeUndefined();
    expect(validRequestId('abc\r\nX-Evil: 1')).toBeUndefined();
    expect(validRequestId('')).toBeUndefined();
    expect(validRequestId(null)).toBeUndefined();
    expect(validRequestId('a'.repeat(129))).toBeUndefined();
  });

  it('gera um UUID quando o id não serve', () => {
    expect(resolveRequestId('abc\n')).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
  });
});
