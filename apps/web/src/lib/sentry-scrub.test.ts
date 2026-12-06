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

  it('mascara token do Mercado Pago, cookie de sessão, segredo opaco longo e CPF', () => {
    const mp = 'APP_USR-1234567890123456-120512-0a1b2c3d4e5f60718293a4b5c6d7e8f9-123456789';
    expect(maskText(`erro com ${mp}`)).toBe('erro com [token]');
    expect(maskText('TEST-1234567890123456-120512-abcdef')).toBe('[token]');
    expect(maskText('cookie admin_session=Zk3pQ9vLx2mN8aB7cD4eF5gH6iJ0kL1mN2oP3qR4sT5')).toBe(
      'cookie admin_session=[token]',
    );
    expect(maskText('valor Zk3pQ9vLx2mN8aB7cD4eF5gH6iJ0kL1mN2oP3qR4sT5 solto')).toBe(
      'valor [token] solto',
    );
    expect(maskText('cpf 123.456.789-09')).toBe('cpf [cpf]');
  });

  it('mascara chave com prefixo, JSON, Basic e telefone sem DDD', () => {
    const value = join('s3', 'gr', 'ed0', '99');
    expect(maskText(join('access', '_token=', value))).toBe(join('access', '_token=[token]'));
    expect(maskText(join('accessTo', 'ken: ', value))).toBe(join('accessTo', 'ken: [token]'));
    expect(maskText(`{"${join('tok', 'en')}":"${value}"}`)).toBe(
      `{"${join('tok', 'en')}":"[token]"}`,
    );
    expect(maskText(`Authorization: Basic ${join('dXNlcjpw', 'YXNz')}`)).not.toContain('dXNlcjpw');
    expect(maskText('ligue 91234-5678 ou 1234-5678')).toBe('ligue [telefone] ou [telefone]');
  });

  it('mascara o cabeçalho Cookie inteiro, com todos os pares', () => {
    const sid = join('Zk3p', 'Q9vL');
    expect(maskText(`Cookie: ${join('admin_', 'session')}=${sid}; tema=escuro; outra=y`)).toBe(
      'Cookie: [token]',
    );
    expect(maskText(`resp Set-Cookie: sid=${sid}; Path=/; HttpOnly`)).toBe(
      'resp Set-Cookie: [token]',
    );
  });

  it('mascara CPF sem pontuação só com dígitos verificadores válidos', () => {
    const valid = join('5299', '8224', '725');
    expect(maskText(`cpf ${valid} ok`)).toBe('cpf [cpf] ok');
    expect(maskText('pagamento 12345678901 ok')).toBe('pagamento 12345678901 ok');
    expect(maskText('11111111111')).toBe('11111111111');
  });

  it('não leva tempo quadrático com texto longo', () => {
    const long = 'a'.repeat(50_000);
    const start = performance.now();
    maskText(long);
    maskText(`${long}=`);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('passa o caminho da URL e a transaction pelo mascaramento', () => {
    const event = dirtyEvent();
    event.request = { url: 'https://loja.example.com/pedido/ana@example.com/fone/11912345678?x=1' };
    event.transaction = 'GET /pedido/ana@example.com';
    const out = scrubEvent(event);
    expect(out.request?.url).toBe('https://loja.example.com/pedido/[email]/fone/[telefone]');
    expect(out.transaction).toBe('GET /pedido/[email]');
  });

  it('mascara os argumentos de texto de logentry', () => {
    const event = dirtyEvent();
    event.logentry = {
      message: 'Falha %s %s',
      params: ['ana@example.com', { nota: 'fone (11) 91234-5678', senha: 'x' }] as never,
    };
    const out = JSON.stringify(scrubEvent(event).logentry);
    expect(out).not.toContain('ana@example.com');
    expect(out).not.toContain('91234-5678');
    expect(out).toContain('[Filtered]');
  });

  it('deixa passar texto sem dado pessoal', () => {
    expect(maskText('A API respondeu 500 em /products')).toBe('A API respondeu 500 em /products');
    expect(maskText('pedido 9d2f3c4e-1111-4222-8333-444455556666')).toBe(
      'pedido 9d2f3c4e-1111-4222-8333-444455556666',
    );
    expect(maskText('sessão expirada, tente de novo')).toBe('sessão expirada, tente de novo');
  });
});
