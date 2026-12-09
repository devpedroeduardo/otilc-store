import { randomBytes } from 'node:crypto';
import { brandConfig, emailConfig, loadEnv, pixConfig } from './env';

const DATABASE_URL = 'postgres://u@localhost:5432/db';
// Valores gerados na hora: nenhum segredo real no teste.
const pix = {
  MP_ACCESS_TOKEN: `TEST-${randomBytes(16).toString('hex')}`,
  MP_WEBHOOK_SECRET: randomBytes(32).toString('hex'),
};
// O restante que a produção exige (spec-016). Certificado fictício, só com o formato PEM.
const CA_PEM = `-----BEGIN CERTIFICATE-----\n${randomBytes(48).toString('base64')}\n-----END CERTIFICATE-----\n`;
const prod = {
  DATABASE_URL,
  NODE_ENV: 'production',
  STORE_BRAND: 'otilc',
  ...pix,
  WEB_ORIGIN: 'https://loja.example.test',
  DATABASE_CA_CERT: CA_PEM,
};

describe('loadEnv', () => {
  describe('marca da loja (spec-038)', () => {
    it('fora de produção, sem STORE_BRAND (ou vazia), carrega a OTILC', () => {
      for (const source of [
        { DATABASE_URL },
        { DATABASE_URL, STORE_BRAND: '' },
        { DATABASE_URL, NODE_ENV: 'test' },
      ]) {
        const env = loadEnv(source);
        expect(env.STORE_BRAND).toBe('otilc');
        expect(brandConfig(env).name).toBe('OTILC');
      }
    });

    it('em produção, não sobe sem STORE_BRAND (ausente ou vazia), em vez de cair na OTILC', () => {
      for (const STORE_BRAND of [undefined, '']) {
        expect(() => loadEnv({ ...prod, STORE_BRAND })).toThrow(
          'Configuração inválida: STORE_BRAND: Obrigatória em produção: defina otilc ou demo.',
        );
      }
    });

    it('em produção, carrega a marca declarada', () => {
      expect(loadEnv(prod).STORE_BRAND).toBe('otilc');
      const env = loadEnv({ ...prod, STORE_BRAND: 'demo' });
      expect(env.STORE_BRAND).toBe('demo');
      expect(brandConfig(env).name).toBe('Loja Demo');
    });

    it('STORE_BRAND=demo carrega a Loja Demo', () => {
      const env = loadEnv({ DATABASE_URL, STORE_BRAND: 'demo' });
      expect(env.STORE_BRAND).toBe('demo');
      expect(brandConfig(env).name).toBe('Loja Demo');
    });

    it('valor desconhecido não carrega, sem cair em marca nenhuma', () => {
      for (const STORE_BRAND of ['marca-x', 'OTILC', 'Demo', ' demo']) {
        expect(() => loadEnv({ DATABASE_URL, STORE_BRAND })).toThrow(
          'Configuração inválida: STORE_BRAND: Use otilc ou demo.',
        );
      }
    });
  });

  it('aplica valores padrão', () => {
    const env = loadEnv({ DATABASE_URL });
    expect(env.PORT).toBe(3333);
    expect(env.ORDER_HOLD_MINUTES).toBe(30);
    expect(env.PAYMENT_RECONCILIATION_INTERVAL_MS).toBe(300_000);
  });

  it('intervalo da conciliação: inteiro entre 30 s e 1 h', () => {
    expect(loadEnv({ DATABASE_URL, PAYMENT_RECONCILIATION_INTERVAL_MS: '60000' })).toMatchObject({
      PAYMENT_RECONCILIATION_INTERVAL_MS: 60_000,
    });
    for (const bad of ['0', '29999', '3600001', '60000.5', 'abc']) {
      expect(() => loadEnv({ DATABASE_URL, PAYMENT_RECONCILIATION_INTERVAL_MS: bad })).toThrow(
        /PAYMENT_RECONCILIATION_INTERVAL_MS/,
      );
    }
  });

  it('não sobe sem DATABASE_URL', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it('fora de produção, Pix fica desligado se faltar qualquer variável do Mercado Pago', () => {
    expect(pixConfig(loadEnv({ DATABASE_URL }))).toBeNull();
    for (const key of Object.keys(pix) as (keyof typeof pix)[]) {
      const partial = { DATABASE_URL, ...pix, [key]: '' };
      expect(pixConfig(loadEnv(partial))).toBeNull();
    }
  });

  it('com as duas variáveis, o Pix fica ligado', () => {
    expect(pixConfig(loadEnv({ DATABASE_URL, NODE_ENV: 'test', ...pix }))).toEqual({
      accessToken: pix.MP_ACCESS_TOKEN,
      webhookSecret: pix.MP_WEBHOOK_SECRET,
    });
  });

  it('em produção, não sobe sem as variáveis do Mercado Pago', () => {
    expect(() => loadEnv({ DATABASE_URL, NODE_ENV: 'production' })).toThrow(
      /MP_ACCESS_TOKEN.*MP_WEBHOOK_SECRET/,
    );
    expect(() => loadEnv({ ...prod, MP_WEBHOOK_SECRET: '' })).toThrow(/MP_WEBHOOK_SECRET/);
    expect(loadEnv(prod).MP_ACCESS_TOKEN).toBe(pix.MP_ACCESS_TOKEN);
  });

  it('em produção, não sobe sem DATABASE_CA_CERT', () => {
    expect(() => loadEnv({ ...prod, DATABASE_CA_CERT: undefined })).toThrow(
      /DATABASE_CA_CERT: Obrigatória em produção/,
    );
    expect(() => loadEnv({ ...prod, DATABASE_CA_CERT: '' })).toThrow(/DATABASE_CA_CERT/);
    expect(loadEnv(prod).DATABASE_CA_CERT).toBe(CA_PEM);
  });

  describe('DATABASE_SSL (spec-043)', () => {
    const { DATABASE_CA_CERT: _ca, ...prodSemCa } = prod;

    it('em produção, sem CA e sem DATABASE_SSL, não sobe, como antes', () => {
      expect(() => loadEnv(prodSemCa)).toThrow(/DATABASE_CA_CERT: Obrigatória em produção/);
    });

    it('em produção, DATABASE_SSL=disable sem CA sobe', () => {
      const env = loadEnv({ ...prodSemCa, DATABASE_SSL: 'disable' });
      expect(env.DATABASE_SSL).toBe('disable');
      expect(env.DATABASE_CA_CERT).toBeUndefined();
    });

    it('qualquer outro valor derruba o boot com mensagem clara, em produção ou fora dela', () => {
      for (const DATABASE_SSL of ['false', '0', 'off', '', 'DISABLE', ' disable', 'disabled']) {
        for (const base of [prodSemCa, { DATABASE_URL }]) {
          expect(() => loadEnv({ ...base, DATABASE_SSL })).toThrow(
            /DATABASE_SSL: Só aceita disable, escrito por extenso/,
          );
        }
      }
    });

    it('com CA e sem DATABASE_SSL, nada muda', () => {
      const env = loadEnv(prod);
      expect(env.DATABASE_CA_CERT).toBe(CA_PEM);
      expect(env.DATABASE_SSL).toBeUndefined();
    });

    it('disable com o banco fora da rede Docker (host com ponto ou IP) não sobe', () => {
      for (const host of ['pooler.example.test', '10.0.0.5']) {
        expect(() =>
          loadEnv({
            ...prodSemCa,
            DATABASE_URL: `postgres://u@${host}:5432/db`,
            DATABASE_SSL: 'disable',
          }),
        ).toThrow(/DATABASE_SSL: disable só vale com o host do banco igual a um nome de serviço/);
      }
      expect(
        loadEnv({
          ...prodSemCa,
          DATABASE_URL: 'postgres://u@postgres:5432/db',
          DATABASE_SSL: 'disable',
        }).DATABASE_SSL,
      ).toBe('disable');
    });

    it('disable com host ou hostaddr na query da DATABASE_URL não sobe', () => {
      for (const query of ['host=evil.example.com', 'hostaddr=192.0.2.10']) {
        expect(() =>
          loadEnv({
            ...prodSemCa,
            DATABASE_URL: `postgres://u@postgres:5432/db?${query}`,
            DATABASE_SSL: 'disable',
          }),
        ).toThrow(/DATABASE_SSL: disable não aceita host, hostaddr nem user na query/);
      }
    });

    it('CA e DATABASE_SSL=disable juntas não sobem', () => {
      expect(() => loadEnv({ ...prod, DATABASE_SSL: 'disable' })).toThrow(
        /DATABASE_SSL: Não combine disable com DATABASE_CA_CERT/,
      );
    });
  });

  it('DATABASE_CA_CERT precisa ser PEM e é opcional fora de produção', () => {
    expect(() => loadEnv({ DATABASE_URL, DATABASE_CA_CERT: 'nao-e-pem' })).toThrow(
      /DATABASE_CA_CERT: Precisa ser um PEM/,
    );
    expect(loadEnv({ DATABASE_URL }).DATABASE_CA_CERT).toBeUndefined();
  });

  it('em produção, WEB_ORIGIN é obrigatória: só a origem, com https', () => {
    // Sem a variável vale o padrão http://localhost:3000, que não serve em produção.
    expect(() => loadEnv({ ...prod, WEB_ORIGIN: undefined })).toThrow(/WEB_ORIGIN/);
    for (const bad of [
      'http://loja.example.test',
      'https://loja.example.test/',
      'https://loja.example.test/admin',
    ]) {
      expect(() => loadEnv({ ...prod, WEB_ORIGIN: bad })).toThrow(/WEB_ORIGIN/);
    }
    expect(loadEnv(prod).WEB_ORIGIN).toBe('https://loja.example.test');
    // Fora de produção, o padrão local continua valendo.
    expect(loadEnv({ DATABASE_URL }).WEB_ORIGIN).toBe('http://localhost:3000');
  });

  it('em produção, o erro de configuração nunca traz valores', () => {
    const origin = 'http://origem-ficticia.example.test';
    try {
      loadEnv({ ...prod, WEB_ORIGIN: origin, DATABASE_CA_CERT: '' });
      throw new Error('deveria falhar');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toMatch(/WEB_ORIGIN/);
      expect(message).toMatch(/DATABASE_CA_CERT/);
      for (const value of [origin, DATABASE_URL, ...Object.values(pix)]) {
        expect(message).not.toContain(value);
      }
    }
  });

  it('a URL de notificação não é mais lida: a que sobrar no ambiente não muda nada', () => {
    const env = loadEnv({ ...prod, MP_NOTIFICATION_URL: 'http://api.example.test/webhook' });
    expect(env).not.toHaveProperty('MP_NOTIFICATION_URL');
    expect(pixConfig(env)).not.toHaveProperty('notificationUrl');
  });

  it('a mensagem de erro nunca traz o valor das variáveis', () => {
    const token = 'x'.repeat(501);
    try {
      loadEnv({ DATABASE_URL, ...pix, MP_ACCESS_TOKEN: token });
      throw new Error('deveria falhar');
    } catch (err) {
      expect((err as Error).message).toMatch(/MP_ACCESS_TOKEN/);
      expect((err as Error).message).not.toContain(token);
      expect((err as Error).message).not.toContain(pix.MP_WEBHOOK_SECRET);
    }
  });

  describe('e-mail de confirmação (spec-036)', () => {
    // Chave gerada na hora, com o prefixo do Resend: nenhum valor real no teste.
    const resendKey = `re_teste_${randomBytes(16).toString('hex')}`;
    const resend = {
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: resendKey,
      EMAIL_FROM: 'OTILC <pedidos@example.com>',
    };

    it('sem nenhuma variável de e-mail, carrega com log, sem reply-to e intervalo de 30 s', () => {
      const env = loadEnv({ DATABASE_URL });
      expect(env.EMAIL_PROVIDER).toBe('log');
      expect(env.EMAIL_OUTBOX_INTERVAL_MS).toBe(30_000);
      expect(emailConfig(env)).toEqual({ provider: 'log', replyTo: null });
      // Também em produção: o envio real só liga depois de o domínio ser verificado.
      expect(emailConfig(loadEnv(prod))).toEqual({ provider: 'log', replyTo: null });
    });

    it('EMAIL_PROVIDER=resend sem RESEND_API_KEY ou sem EMAIL_FROM não carrega', () => {
      expect(() => loadEnv({ DATABASE_URL, ...resend, RESEND_API_KEY: '' })).toThrow(
        /RESEND_API_KEY: Obrigatória com EMAIL_PROVIDER=resend/,
      );
      expect(() => loadEnv({ DATABASE_URL, ...resend, EMAIL_FROM: undefined })).toThrow(
        /EMAIL_FROM/,
      );
    });

    it('com resend completo, devolve chave, remetente e reply-to', () => {
      const env = loadEnv({ ...prod, ...resend, EMAIL_REPLY_TO: 'atendimento@example.com' });
      expect(emailConfig(env)).toEqual({
        provider: 'resend',
        apiKey: resendKey,
        from: 'OTILC <pedidos@example.com>',
        replyTo: 'atendimento@example.com',
      });
    });

    it('valida provedor, remetente, reply-to e intervalo', () => {
      expect(() => loadEnv({ DATABASE_URL, EMAIL_PROVIDER: 'smtp' })).toThrow(/EMAIL_PROVIDER/);
      for (const bad of ['sem-arroba', 'OTILC pedidos@example.com', 'OTILC <a b@example.com>']) {
        expect(() => loadEnv({ DATABASE_URL, EMAIL_FROM: bad })).toThrow(/EMAIL_FROM/);
      }
      expect(loadEnv({ DATABASE_URL, EMAIL_FROM: 'pedidos@example.com' }).EMAIL_FROM).toBe(
        'pedidos@example.com',
      );
      expect(() => loadEnv({ DATABASE_URL, EMAIL_REPLY_TO: 'nao-e-email' })).toThrow(
        /EMAIL_REPLY_TO/,
      );
      for (const bad of ['4999', '3600001', 'abc']) {
        expect(() => loadEnv({ DATABASE_URL, EMAIL_OUTBOX_INTERVAL_MS: bad })).toThrow(
          /EMAIL_OUTBOX_INTERVAL_MS/,
        );
      }
    });

    it('o erro de configuração não traz a chave do Resend', () => {
      try {
        loadEnv({ DATABASE_URL, ...resend, EMAIL_FROM: '' });
        throw new Error('deveria falhar');
      } catch (err) {
        expect((err as Error).message).toMatch(/EMAIL_FROM/);
        expect((err as Error).message).not.toContain(resendKey);
      }
    });
  });
});
