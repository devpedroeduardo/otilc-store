import type { ErrorEvent } from '@sentry/nextjs';
import { describe, expect, it } from 'vitest';
import { maskText, scrubEvent } from './sentry-scrub';

// Valores montados na hora: nenhum literal com cara de chave no repositório (gitleaks).
const join = (...parts: string[]) => parts.join('');
const FAKE_SECRET = join('abc', 'def', '123', '456');
const FAKE_PASSWORD = join('teste', '-', '1234');

function dirtyEvent(): ErrorEvent {
  return {
    type: undefined,
    message: 'Falha para ana@example.com, fone (11) 91234-5678',
    user: { id: '1', email: 'ana@example.com', ip_address: '203.0.113.9' },
    server_name: 'maquina-interna',
    request: {
      url: 'https://loja.example.com/carrinho?email=ana@example.com&token=abc',
      method: 'POST',
      cookies: { sid: 'segredo' },
      headers: { cookie: 'sid=segredo', authorization: 'Bearer abc.def.ghi' },
      data: { email: 'ana@example.com' },
      query_string: 'email=ana@example.com',
    },
    exception: {
      values: [
        {
          type: 'Error',
          value: 'Pedido de ana@example.com falhou, ' + join('tok', 'en=', FAKE_SECRET),
        },
      ],
    },
    extra: {
      email: 'ana@example.com',
      nota: 'ligar para +55 11 91234-5678',
      aninhado: { senha: FAKE_PASSWORD, texto: 'contato ana@example.com' },
    },
    tags: { correlation_id: 'req-42', quem: 'ana@example.com' },
    breadcrumbs: [
      {
        category: 'console',
        message: 'enviando para ana@example.com',
        data: { url: 'https://loja.example.com/x?email=ana@example.com' },
      },
    ],
  };
}

describe('scrubEvent (beforeSend)', () => {
  it('remove user, cookies, cabeçalhos, corpo e query string', () => {
    const event = scrubEvent(dirtyEvent());
    expect(event.user).toBeUndefined();
    expect(event.server_name).toBeUndefined();
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.headers).toBeUndefined();
    expect(event.request?.data).toBeUndefined();
    expect(event.request?.query_string).toBeUndefined();
    expect(event.request?.url).toBe('https://loja.example.com/carrinho');
    expect(event.request?.method).toBe('POST');
  });

  it('mascara e-mail, telefone e token em mensagens, exceções, extra, tags e breadcrumbs', () => {
    const event = scrubEvent(dirtyEvent());
    const out = JSON.stringify(event);
    expect(out).not.toContain('ana@example.com');
    expect(out).not.toContain('91234-5678');
    expect(out).not.toContain(FAKE_SECRET);
    expect(out).not.toContain(FAKE_PASSWORD);
    expect(out).not.toContain('203.0.113.9');
    expect(event.message).toBe('Falha para [email], fone [telefone]');
    expect(event.breadcrumbs?.[0]?.data).toBeUndefined();
  });

  it('mantém o id de correlação', () => {
    expect(scrubEvent(dirtyEvent()).tags?.correlation_id).toBe('req-42');
  });
});

describe('maskText', () => {
  it('mascara os formatos comuns de telefone e token', () => {
    expect(maskText('11912345678')).toBe('[telefone]');
    expect(maskText('+55 (11) 1234-5678')).toBe('[telefone]');
    expect(maskText('Authorization: Bearer abc.def-123')).toBe('Authorization: Bearer [token]');
    expect(maskText('eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl')).toBe('[token]');
    expect(maskText('0123456789abcdef0123456789abcdef')).toBe('[token]');
  });

  it('deixa passar texto sem dado pessoal', () => {
    expect(maskText('A API respondeu 500 em /products')).toBe('A API respondeu 500 em /products');
    expect(maskText('pedido 9d2f3c4e-1111-4222-8333-444455556666')).toContain('pedido');
  });
});
