import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import { z } from 'zod';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;

/** Variáveis que decidem o SSL da conexão: o `process.env` ou o `Env` já validado. */
export interface DatabaseSslSource {
  NODE_ENV?: string;
  DATABASE_CA_CERT?: string;
  DATABASE_SSL?: string;
}

const DATABASE_SSL_MESSAGE = 'Só aceita disable, escrito por extenso.';
/** Com as duas variáveis não fica claro se o SSL vale: o boot para em vez de escolher uma. */
export const DATABASE_SSL_WITH_CA = 'Não combine disable com DATABASE_CA_CERT.';

/**
 * `DATABASE_SSL` (spec-043): só o valor `disable` desliga o SSL, para o Postgres na rede Docker
 * privada do VPS. Qualquer outro valor, vazio inclusive, é erro. É a única regra: o env.ts, o
 * migrator e a seed usam este schema.
 */
export const databaseSslSchema = z.literal('disable', { message: DATABASE_SSL_MESSAGE }).optional();

/**
 * O banco sem SSL só existe na rede Docker privada, em que o host é o nome de um serviço (ex.:
 * `postgres`). Host com ponto, IP, IPv6 ou lista de hosts é banco fora dela, como o Supabase: lá
 * a senha iria em texto puro.
 */
const DATABASE_SSL_HOST =
  'disable só vale com o host do banco igual a um nome de serviço da rede Docker, sem ponto.';
const DATABASE_SSL_QUERY =
  'disable não aceita host, hostaddr nem user na query da DATABASE_URL: trocam o destino.';

/**
 * Parâmetros da query que o `pg` usa no lugar do que está escrito na URL: `host` troca o destino
 * (pg-connection-string copia a query para a configuração e o `host` dela vence), `hostaddr` é o
 * equivalente do libpq e `user` troca o usuário. A seed e o `DATABASE_SSL=disable` recusam os três.
 */
const CONNECTION_OVERRIDES = ['host', 'hostaddr', 'user'] as const;

/** O primeiro parâmetro da query que troca destino ou usuário, ou `undefined`. */
export function connectionOverride(url: URL): string | undefined {
  return CONNECTION_OVERRIDES.find((key) => url.searchParams.has(key));
}

/**
 * Por que `disable` não vale para esta URL, ou `null` se vale: o host precisa ser um nome de
 * serviço do Docker e a query não pode trocar o destino. Sem host na conexão, o `pg` cairia no
 * `PGHOST` do ambiente; aqui o host vazio já é recusado.
 */
export function databaseSslDisableProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return DATABASE_SSL_HOST;
  }
  if (connectionOverride(parsed)) return DATABASE_SSL_QUERY;
  return /^[A-Za-z0-9_-]+$/.test(parsed.hostname) ? null : DATABASE_SSL_HOST;
}

/**
 * `true` com `DATABASE_SSL=disable` e o banco num nome de serviço do Docker, `false` sem a
 * variável. Outro valor, ou `disable` com destino fora da rede Docker, derruba o boot.
 */
export function isDatabaseSslDisabled(value: unknown, url: string): boolean {
  const parsed = databaseSslSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Configuração inválida: DATABASE_SSL: ${DATABASE_SSL_MESSAGE}`);
  }
  if (parsed.data !== 'disable') return false;
  const problem = databaseSslDisableProblem(url);
  if (problem) throw new Error(`Configuração inválida: DATABASE_SSL: ${problem}`);
  return true;
}

// No `pg`, parâmetros de SSL na URL sobrescrevem o `ssl` do Pool (`sslmode=no-verify` desliga a
// verificação). Com o CA configurado, eles saem da URL e vale só a configuração abaixo.
const URL_SSL_PARAMS = ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat'];

function withoutSslParams(url: string): string {
  const parsed = new URL(url);
  const present = URL_SSL_PARAMS.filter((p) => parsed.searchParams.has(p));
  if (present.length === 0) return url;
  for (const p of present) parsed.searchParams.delete(p);
  return parsed.toString();
}

/**
 * Configuração do pool, a mesma na API e no migrator (spec-016). Em produção exige
 * `DATABASE_CA_CERT` e usa SSL verificando o certificado e o host, a não ser com
 * `DATABASE_SSL=disable` (spec-043), que conecta sem SSL. Fora de produção, sem o CA, conecta sem
 * SSL como no Postgres local.
 */
export function poolConfig(url: string, source: DatabaseSslSource = process.env): PoolConfig {
  const ca = source.DATABASE_CA_CERT || undefined;
  const sslDisabled = isDatabaseSslDisabled(source.DATABASE_SSL, url);
  if (sslDisabled && ca) {
    throw new Error(`Configuração inválida: DATABASE_SSL: ${DATABASE_SSL_WITH_CA}`);
  }
  if (source.NODE_ENV === 'production' && !ca && !sslDisabled) {
    throw new Error('Configuração inválida: DATABASE_CA_CERT: Obrigatória em produção.');
  }
  if (!ca) return { connectionString: url, max: 10 };
  return {
    connectionString: withoutSslParams(url),
    max: 10,
    ssl: { rejectUnauthorized: true, ca },
  };
}

export function createDatabase(
  url: string,
  source: DatabaseSslSource = process.env,
): { db: Database; pool: Pool } {
  const pool = new Pool(poolConfig(url, source));
  return { db: drizzle(pool, { schema }), pool };
}

export const DB = Symbol('DB');
export const PG_POOL = Symbol('PG_POOL');
