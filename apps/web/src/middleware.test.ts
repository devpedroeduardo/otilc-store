// @vitest-environment node
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { config, middleware } from './middleware';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function run(id?: string) {
  const headers = new Headers();
  if (id !== undefined) headers.set('x-request-id', id);
  return middleware(new NextRequest('http://localhost/produto/x', { headers }));
}

describe('middleware (id de correlação)', () => {
  it('devolve o id recebido quando ele passa na regex', () => {
    expect(run('abc-123_X.y').headers.get('x-request-id')).toBe('abc-123_X.y');
  });

  it('repassa o id à renderização como cabeçalho de requisição', () => {
    const res = run('abc-123');
    expect(res.headers.get('x-middleware-request-x-request-id')).toBe('abc-123');
    expect(res.headers.get('x-middleware-override-headers')).toContain('x-request-id');
  });

  it('gera um UUID quando o id falta', () => {
    expect(run().headers.get('x-request-id')).toMatch(UUID);
  });

  it('gera um UUID quando o id tem caractere fora da regex', () => {
    expect(run('abc def').headers.get('x-request-id')).toMatch(UUID);
    expect(run('abc;x=1').headers.get('x-request-id')).toMatch(UUID);
  });

  it('gera um UUID quando o id passa de 128 caracteres', () => {
    expect(run('a'.repeat(129)).headers.get('x-request-id')).toMatch(UUID);
    expect(run('a'.repeat(128)).headers.get('x-request-id')).toBe('a'.repeat(128));
  });

  it('não muda o resto da resposta (sem redirecionamento nem cookie)', () => {
    const res = run('abc');
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('o matcher deixa de fora arquivos estáticos e pega as páginas', () => {
    const [source] = config.matcher;
    const matcher = new RegExp(`^${source}$`);
    for (const skipped of [
      '/_next/static/chunks/a.js',
      '/_next/image',
      '/favicon.ico',
      '/brands/otilc/logo.svg',
      '/products/a.webp',
    ]) {
      expect(matcher.test(skipped), skipped).toBe(false);
    }
    for (const hit of ['/', '/produto/camiseta', '/admin/login', '/api/admin/me']) {
      expect(matcher.test(hit), hit).toBe(true);
    }
  });
});
