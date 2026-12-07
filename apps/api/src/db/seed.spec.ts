import { assertLocalDatabaseUrl, seedData, seedTarget } from './seed';

describe('assertLocalDatabaseUrl', () => {
  it.each([
    'postgres://otilc:otilc@localhost:5432/otilc',
    'postgres://otilc:otilc@127.0.0.1:5432/otilc',
    'postgres://otilc:otilc@db:5432/otilc',
  ])('permite banco local: %s', (url) => {
    expect(() => assertLocalDatabaseUrl(url)).not.toThrow();
  });

  it('recusa banco remoto sem executar nada', () => {
    expect(() =>
      assertLocalDatabaseUrl(
        'postgres://usuario:teste-ficticio@db.producao.example.com:5432/otilc',
      ),
    ).toThrow(/não é local/i);
  });

  it('não vaza usuário nem senha na mensagem de erro', () => {
    const url = 'postgres://usuario:teste-ficticio@db.producao.example.com:5432/otilc';
    let message = '';
    try {
      assertLocalDatabaseUrl(url);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/não é local/i);
    expect(message).not.toContain('teste-ficticio');
    expect(message).not.toContain('usuario');
  });

  it('recusa URL sem host', () => {
    expect(() => assertLocalDatabaseUrl('postgres:///otilc')).toThrow(/não é local/i);
  });

  it('recusa URL malformada', () => {
    expect(() => assertLocalDatabaseUrl('isso-nao-e-uma-url')).toThrow(/inválida/i);
  });
});

describe('seedTarget (spec-042)', () => {
  const remoteHost = 'pooler.demo.example.test';
  const remoteUrl = `postgres://usuario:teste-ficticio@${remoteHost}:5432/postgres`;
  const localUrl = 'postgres://otilc:otilc@localhost:5432/otilc';

  it('no banco local, segue a regra da API: sem marca, a OTILC', () => {
    expect(seedTarget(localUrl, {})).toBe('otilc');
    expect(seedTarget(localUrl, { STORE_BRAND: '' })).toBe('otilc');
    expect(seedTarget(localUrl, { STORE_BRAND: 'demo' })).toBe('demo');
    expect(() => seedTarget(localUrl, { STORE_BRAND: 'outra' })).toThrow(/Marca desconhecida/);
  });

  it('banco remoto com SEED_REMOTE_HOST igual ao host e STORE_BRAND=demo: libera a demo', () => {
    expect(seedTarget(remoteUrl, { STORE_BRAND: 'demo', SEED_REMOTE_HOST: remoteHost })).toBe(
      'demo',
    );
  });

  it('banco remoto com SEED_REMOTE_HOST ausente ou diferente: bloqueia', () => {
    for (const SEED_REMOTE_HOST of [undefined, '', 'outro.example.test', `${remoteHost}.`]) {
      expect(() => seedTarget(remoteUrl, { STORE_BRAND: 'demo', SEED_REMOTE_HOST })).toThrow(
        /não é local.*SEED_REMOTE_HOST/,
      );
    }
  });

  it('banco remoto com a OTILC ou sem marca: bloqueia, mesmo com o host liberado', () => {
    for (const STORE_BRAND of ['otilc', undefined, '', 'Demo']) {
      expect(() => seedTarget(remoteUrl, { STORE_BRAND, SEED_REMOTE_HOST: remoteHost })).toThrow(
        /só a Loja Demo/,
      );
    }
  });

  it('a mensagem de bloqueio não traz usuário nem senha', () => {
    let message = '';
    try {
      seedTarget(remoteUrl, { STORE_BRAND: 'demo' });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/não é local/);
    expect(message).not.toContain('teste-ficticio');
    expect(message).not.toContain('usuario');
  });
});

describe('estoque do seed (spec-042)', () => {
  it('a OTILC segue com peça única; a demo tem 20 por variação', () => {
    expect(seedData.otilc.stock).toBe(1);
    expect(seedData.demo.stock).toBe(20);
  });
});
