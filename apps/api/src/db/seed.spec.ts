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
  const remoteUser = 'postgres.refdemo';
  const remoteUrl = `postgres://${remoteUser}:teste-ficticio@${remoteHost}:5432/postgres`;
  const localUrl = 'postgres://otilc:otilc@localhost:5432/otilc';
  // Certificado fictício: o seedTarget só confere que ele existe.
  const ca = '-----BEGIN CERTIFICATE-----\nteste\n-----END CERTIFICATE-----';
  const demoEnv = {
    STORE_BRAND: 'demo',
    SEED_REMOTE_TARGET: `${remoteUser}@${remoteHost}`,
    DATABASE_CA_CERT: ca,
  };

  it('no banco local, segue a regra da API: sem marca, a OTILC', () => {
    expect(seedTarget(localUrl, {})).toBe('otilc');
    expect(seedTarget(localUrl, { STORE_BRAND: '' })).toBe('otilc');
    expect(seedTarget(localUrl, { STORE_BRAND: 'demo' })).toBe('demo');
    expect(() => seedTarget(localUrl, { STORE_BRAND: 'outra' })).toThrow(/Marca desconhecida/);
  });

  it('banco remoto com usuário@host igual, STORE_BRAND=demo e CA: libera a demo', () => {
    expect(seedTarget(remoteUrl, demoEnv)).toBe('demo');
  });

  it('mesmo host do pooler com outro usuário (outro projeto): bloqueia', () => {
    const otherProject = `postgres://postgres.refotilc:teste-ficticio@${remoteHost}:5432/postgres`;
    expect(() => seedTarget(otherProject, demoEnv)).toThrow(/não é local.*SEED_REMOTE_TARGET/);
  });

  it('SEED_REMOTE_TARGET ausente, só com o host ou diferente: bloqueia', () => {
    for (const SEED_REMOTE_TARGET of [
      undefined,
      '',
      remoteHost,
      `@${remoteHost}`,
      `${remoteUser}@outro.example.test`,
      `${remoteUser}@${remoteHost}.`,
    ]) {
      expect(() => seedTarget(remoteUrl, { ...demoEnv, SEED_REMOTE_TARGET })).toThrow(
        /não é local.*SEED_REMOTE_TARGET/,
      );
    }
  });

  it('URL remota sem usuário: bloqueia, mesmo com o alvo "@host"', () => {
    const url = `postgres://${remoteHost}:5432/postgres`;
    expect(() => seedTarget(url, { ...demoEnv, SEED_REMOTE_TARGET: `@${remoteHost}` })).toThrow(
      /não é local/,
    );
  });

  it('banco remoto com a OTILC ou sem marca: bloqueia, mesmo com o alvo certo', () => {
    for (const STORE_BRAND of ['otilc', undefined, '', 'Demo']) {
      expect(() => seedTarget(remoteUrl, { ...demoEnv, STORE_BRAND })).toThrow(/só a Loja Demo/);
    }
  });

  it('banco remoto sem DATABASE_CA_CERT: bloqueia', () => {
    for (const DATABASE_CA_CERT of [undefined, '']) {
      expect(() => seedTarget(remoteUrl, { ...demoEnv, DATABASE_CA_CERT })).toThrow(
        /DATABASE_CA_CERT/,
      );
    }
  });

  describe('Postgres do VPS, sem SSL na rede Docker (spec-043)', () => {
    const vpsUrl = 'postgres://loja_demo:teste-ficticio@postgres:5432/loja_demo';
    const vpsEnv = { STORE_BRAND: 'demo', SEED_REMOTE_TARGET: 'loja_demo@postgres' };

    it('demo com o alvo certo, sem CA e sem DATABASE_SSL: bloqueia', () => {
      expect(() => seedTarget(vpsUrl, vpsEnv)).toThrow(/DATABASE_CA_CERT.*DATABASE_SSL=disable/);
    });

    it('demo com o alvo certo e DATABASE_SSL=disable: libera a demo', () => {
      expect(seedTarget(vpsUrl, { ...vpsEnv, DATABASE_SSL: 'disable' })).toBe('demo');
    });

    it('OTILC remota com DATABASE_SSL=disable: bloqueia', () => {
      for (const STORE_BRAND of ['otilc', undefined, '']) {
        expect(() =>
          seedTarget(vpsUrl, { ...vpsEnv, STORE_BRAND, DATABASE_SSL: 'disable' }),
        ).toThrow(/só a Loja Demo/);
      }
    });

    it('alvo que não bate com usuário@host: bloqueia, mesmo com DATABASE_SSL=disable', () => {
      for (const SEED_REMOTE_TARGET of [
        undefined,
        'postgres',
        'loja_otilc@postgres',
        'loja_demo@db',
        'loja_demo@postgres.',
      ]) {
        expect(() =>
          seedTarget(vpsUrl, { ...vpsEnv, SEED_REMOTE_TARGET, DATABASE_SSL: 'disable' }),
        ).toThrow(/não é local.*SEED_REMOTE_TARGET/);
      }
    });

    it('demo remota com DATABASE_SSL=disable e host com ponto (Supabase): bloqueia', () => {
      const supabase = `postgres://${remoteUser}:teste-ficticio@${remoteHost}:5432/postgres`;
      expect(() =>
        seedTarget(supabase, {
          STORE_BRAND: 'demo',
          SEED_REMOTE_TARGET: `${remoteUser}@${remoteHost}`,
          DATABASE_SSL: 'disable',
        }),
      ).toThrow(/DATABASE_SSL: disable só vale com o host do banco igual a um nome de serviço/);
    });

    it('host ou hostaddr na query com DATABASE_SSL=disable: bloqueia', () => {
      for (const query of ['host=evil.example.com', 'hostaddr=192.0.2.10']) {
        expect(() =>
          seedTarget(`${vpsUrl}?${query}`, { ...vpsEnv, DATABASE_SSL: 'disable' }),
        ).toThrow(/na query, que troca o destino/);
      }
    });

    it('DATABASE_SSL com outro valor: bloqueia com a mesma regra da API', () => {
      for (const DATABASE_SSL of ['false', 'off', '0', '', 'DISABLE']) {
        expect(() => seedTarget(vpsUrl, { ...vpsEnv, DATABASE_SSL })).toThrow(
          /DATABASE_SSL: Só aceita disable, escrito por extenso/,
        );
      }
    });
  });

  it('recusa host ou usuário na query, que o pg usa no lugar dos da URL', () => {
    for (const url of [
      'postgres://u:teste-ficticio@localhost:5432/db?host=remoto.example.test',
      'postgres://u:teste-ficticio@localhost:5432/db?sslmode=require&hostaddr=192.0.2.10',
      `${remoteUrl}?host=outro.example.test`,
      `${remoteUrl}?user=postgres.refotilc`,
    ]) {
      expect(() => seedTarget(url, demoEnv)).toThrow(/na query, que troca o destino/);
    }
  });

  it('recusa mais de um host e host codificado', () => {
    for (const url of [
      'postgres://u:teste-ficticio@localhost,remoto.example.test:5432/db',
      `postgres://${remoteUser}:teste-ficticio@${remoteHost},outro.example.test:5432/postgres`,
      'postgres://u:teste-ficticio@%6Cocalhost:5432/db',
    ]) {
      expect(() => seedTarget(url, demoEnv)).toThrow(/mais de um host ou host codificado/);
    }
  });

  it('recusa protocolo que não seja postgres', () => {
    expect(() => seedTarget('socket://u@localhost/db', {})).toThrow(/postgres:\/\//);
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
    expect(message).not.toContain(remoteUser);
  });
});

describe('estoque do seed (spec-042)', () => {
  it('a OTILC segue com peça única; a demo tem 20 por variação', () => {
    expect(seedData.otilc.stock).toBe(1);
    expect(seedData.demo.stock).toBe(20);
  });
});
