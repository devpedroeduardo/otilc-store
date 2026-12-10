import { randomBytes } from 'node:crypto';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PoolConfig } from 'pg';
import { poolConfig } from './client';
import { runMigrations } from './migrate';

// O migrator não conecta de verdade: o teste só olha a configuração que chega ao Pool.
const created: PoolConfig[] = [];
jest.mock('pg', () => ({
  Pool: class {
    constructor(config: PoolConfig) {
      created.push(config);
    }
    end = jest.fn(async () => undefined);
  },
}));
jest.mock('drizzle-orm/node-postgres/migrator', () => ({
  migrate: jest.fn(async () => undefined),
}));

const URL_LOCAL = 'postgres://otilc:otilc@localhost:5432/otilc';
const URL_POOLER = 'postgres://usuario:senha-ficticia@pooler.example.test:5432/postgres';
// Certificado fictício: só o formato PEM importa aqui.
const CA_PEM = `-----BEGIN CERTIFICATE-----\n${randomBytes(48).toString('base64')}\n-----END CERTIFICATE-----\n`;

describe('poolConfig', () => {
  it('fora de produção, sem DATABASE_CA_CERT, fica como antes: sem SSL', () => {
    for (const NODE_ENV of [undefined, 'development', 'test']) {
      expect(poolConfig(URL_LOCAL, { NODE_ENV })).toEqual({ connectionString: URL_LOCAL, max: 10 });
      expect(poolConfig(URL_LOCAL, { NODE_ENV, DATABASE_CA_CERT: '' })).toEqual({
        connectionString: URL_LOCAL,
        max: 10,
      });
    }
  });

  it('em produção, usa SSL com verificação e o CA de DATABASE_CA_CERT', () => {
    expect(poolConfig(URL_POOLER, { NODE_ENV: 'production', DATABASE_CA_CERT: CA_PEM })).toEqual({
      connectionString: URL_POOLER,
      max: 10,
      ssl: { rejectUnauthorized: true, ca: CA_PEM },
    });
  });

  it('em produção, sem DATABASE_CA_CERT, recusa conectar sem imprimir valores', () => {
    for (const DATABASE_CA_CERT of [undefined, '']) {
      expect(() => poolConfig(URL_POOLER, { NODE_ENV: 'production', DATABASE_CA_CERT })).toThrow(
        /DATABASE_CA_CERT: Obrigatória em produção/,
      );
    }
    try {
      poolConfig(URL_POOLER, { NODE_ENV: 'production' });
    } catch (err) {
      expect((err as Error).message).not.toContain('senha-ficticia');
    }
  });

  it('parâmetros de SSL da URL não desligam a verificação', () => {
    const config = poolConfig(
      `${URL_POOLER}?sslmode=no-verify&ssl=false&uselibpqcompat=true&application_name=otilc`,
      { NODE_ENV: 'production', DATABASE_CA_CERT: CA_PEM },
    );
    const url = new URL(config.connectionString ?? '');
    expect([...url.searchParams.keys()]).toEqual(['application_name']);
    expect(url.password).toBe('senha-ficticia');
    expect(config.ssl).toEqual({ rejectUnauthorized: true, ca: CA_PEM });
  });
});

describe('poolConfig com DATABASE_SSL (spec-043)', () => {
  const URL_VPS = 'postgres://loja_demo:senha-ficticia@postgres:5432/loja_demo';

  it('em produção, sem CA e sem DATABASE_SSL, recusa como antes', () => {
    expect(() => poolConfig(URL_VPS, { NODE_ENV: 'production' })).toThrow(
      /DATABASE_CA_CERT: Obrigatória em produção/,
    );
  });

  it('em produção, DATABASE_SSL=disable sem CA cria o pool sem ssl', () => {
    const config = poolConfig(URL_VPS, { NODE_ENV: 'production', DATABASE_SSL: 'disable' });
    expect(config).toEqual({ connectionString: URL_VPS, max: 10 });
    expect(config).not.toHaveProperty('ssl');
  });

  it('qualquer outro valor recusa conectar, sem imprimir a URL', () => {
    for (const DATABASE_SSL of ['false', '0', 'off', '', 'DISABLE', 'disable ']) {
      for (const NODE_ENV of ['production', 'development']) {
        expect(() => poolConfig(URL_VPS, { NODE_ENV, DATABASE_SSL })).toThrow(
          /DATABASE_SSL: Só aceita disable, escrito por extenso/,
        );
      }
    }
    try {
      poolConfig(URL_VPS, { NODE_ENV: 'production', DATABASE_SSL: 'off' });
    } catch (err) {
      expect((err as Error).message).not.toContain('senha-ficticia');
    }
  });

  it('disable com host fora da rede Docker (ponto, IP, IPv6, lista) recusa, sem imprimir a URL', () => {
    for (const url of [
      URL_POOLER,
      'postgres://loja_demo:senha-ficticia@db.example.test:5432/loja_demo',
      'postgres://loja_demo:senha-ficticia@10.0.0.5:5432/loja_demo',
      'postgres://loja_demo:senha-ficticia@[::1]:5432/loja_demo',
      'postgres://loja_demo:senha-ficticia@postgres,outro:5432/loja_demo',
      'postgres://loja_demo:senha-ficticia@%70ostgres:5432/loja_demo',
    ]) {
      for (const NODE_ENV of ['production', 'development']) {
        expect(() => poolConfig(url, { NODE_ENV, DATABASE_SSL: 'disable' })).toThrow(
          /DATABASE_SSL: disable só vale com o host do banco igual a um nome de serviço/,
        );
      }
    }
    try {
      poolConfig(URL_POOLER, { NODE_ENV: 'production', DATABASE_SSL: 'disable' });
    } catch (err) {
      expect((err as Error).message).not.toContain('senha-ficticia');
    }
  });

  it('disable com host, hostaddr ou user na query recusa: o pg conectaria em outro destino', () => {
    for (const query of [
      'host=evil.example.com',
      'hostaddr=192.0.2.10',
      'user=postgres',
      'application_name=x&host=evil.example.com',
    ]) {
      const url = `${URL_VPS}?${query}`;
      for (const NODE_ENV of ['production', 'development']) {
        expect(() => poolConfig(url, { NODE_ENV, DATABASE_SSL: 'disable' })).toThrow(
          /DATABASE_SSL: disable não aceita host, hostaddr nem user na query/,
        );
      }
    }
  });

  it('disable aceita nome de serviço do Docker e localhost', () => {
    for (const host of ['postgres', 'db', 'localhost', 'lojas_postgres-1']) {
      const url = `postgres://u:senha-ficticia@${host}:5432/db`;
      expect(poolConfig(url, { NODE_ENV: 'production', DATABASE_SSL: 'disable' })).toEqual({
        connectionString: url,
        max: 10,
      });
    }
  });

  it('com CA e sem DATABASE_SSL, nada muda; com as duas, recusa', () => {
    expect(poolConfig(URL_POOLER, { NODE_ENV: 'production', DATABASE_CA_CERT: CA_PEM })).toEqual({
      connectionString: URL_POOLER,
      max: 10,
      ssl: { rejectUnauthorized: true, ca: CA_PEM },
    });
    expect(() =>
      poolConfig(URL_VPS, {
        NODE_ENV: 'production',
        DATABASE_CA_CERT: CA_PEM,
        DATABASE_SSL: 'disable',
      }),
    ).toThrow(/DATABASE_SSL: Não combine disable com DATABASE_CA_CERT/);
  });
});

describe('runMigrations', () => {
  beforeEach(() => {
    created.length = 0;
    jest.mocked(migrate).mockClear();
  });

  it('usa a mesma configuração de conexão da API, com SSL verificado em produção', async () => {
    const source = { NODE_ENV: 'production', DATABASE_CA_CERT: CA_PEM };
    await runMigrations(URL_POOLER, source);
    expect(created).toEqual([poolConfig(URL_POOLER, source)]);
    expect(created[0]?.ssl).toEqual({ rejectUnauthorized: true, ca: CA_PEM });
    expect(migrate).toHaveBeenCalledTimes(1);
  });

  it('em produção, sem DATABASE_CA_CERT, não chega a migrar', async () => {
    await expect(runMigrations(URL_POOLER, { NODE_ENV: 'production' })).rejects.toThrow(
      /DATABASE_CA_CERT/,
    );
    expect(created).toEqual([]);
    expect(migrate).not.toHaveBeenCalled();
  });

  it('com DATABASE_SSL=disable, migra sem SSL em produção (Postgres do VPS)', async () => {
    await runMigrations(URL_LOCAL, { NODE_ENV: 'production', DATABASE_SSL: 'disable' });
    expect(created).toEqual([{ connectionString: URL_LOCAL, max: 10 }]);
    expect(migrate).toHaveBeenCalledTimes(1);
  });

  it('com DATABASE_SSL=disable e host ou hostaddr na query, não chega a migrar', async () => {
    for (const query of ['host=evil.example.com', 'hostaddr=192.0.2.10']) {
      await expect(
        runMigrations(`postgres://u:senha-ficticia@postgres:5432/db?${query}`, {
          NODE_ENV: 'production',
          DATABASE_SSL: 'disable',
        }),
      ).rejects.toThrow(/DATABASE_SSL: disable não aceita host, hostaddr nem user na query/);
    }
    expect(created).toEqual([]);
    expect(migrate).not.toHaveBeenCalled();
  });

  it('fora de produção, migra sem SSL como hoje', async () => {
    await runMigrations(URL_LOCAL, { NODE_ENV: 'test' });
    expect(created).toEqual([{ connectionString: URL_LOCAL, max: 10 }]);
  });
});
