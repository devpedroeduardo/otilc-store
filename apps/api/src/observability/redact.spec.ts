import pino from 'pino';
import { captureLogs } from '../../test/log-capture';
import { basePinoOptions } from './logger';
import { maskEmail, REDACTED, redactValue, scrubText, SENSITIVE_KEYS } from './redact';

/** Um valor diferente por campo sensível, para provar que nenhum sai no log. */
const secrets = Object.fromEntries(SENSITIVE_KEYS.map((key, i) => [key, `segredo-${i}-${key}`]));

describe('redact dos logs (spec-040)', () => {
  it('mascara os campos sensíveis na raiz e aninhados um nível, sem perder o resto', () => {
    const logs = captureLogs();
    const logger = pino(basePinoOptions('info'), logs.stream);
    logger.info({ ...secrets, orderId: 'pedido-1', nested: { ...secrets, keep: 'ok' } }, 'linha');

    const raw = logs.raw();
    for (const value of Object.values(secrets)) expect(raw).not.toContain(value);
    expect(raw).not.toMatch(/segredo-/);
    const [line] = logs.lines;
    expect(line.orderId).toBe('pedido-1');
    expect(line.email).toBe(REDACTED);
    expect(line['set-cookie']).toBe(REDACTED);
    expect((line.nested as Record<string, unknown>).keep).toBe('ok');
    expect((line.nested as Record<string, unknown>)['x-signature']).toBe(REDACTED);
  });

  it('tira e-mails de mensagens, argumentos de texto e erros', () => {
    const logs = captureLogs();
    const logger = pino(basePinoOptions('info'), logs.stream);
    logger.info('Cliente ana.souza+loja@example.com pagou');
    logger.error({ err: new Error('falha para ana.souza@example.com') }, 'erro');
    logger.info({ ctx: 1 }, 'de %s para %s', 'a@example.test', 'b@example.test');

    const raw = logs.raw();
    expect(raw).not.toMatch(/@example\.(com|test)/);
    expect(raw).toContain('[email]');
  });

  it('maskEmail mostra só a primeira letra e o domínio', () => {
    expect(maskEmail('pedro@example.com')).toBe('p***@example.com');
    expect(maskEmail('a@example.test')).toBe('a***@example.test');
    expect(maskEmail('sem-arroba')).toBe('***');
    expect(maskEmail('@example.com')).toBe('***');
  });

  it('redactValue mascara em qualquer profundidade e sem diferenciar maiúsculas', () => {
    const out = redactValue({
      Authorization: 'Bearer x',
      list: [{ deep: { Customer_Email: 'a@example.com', note: 'oi c@example.com' } }],
      n: 1,
    });
    expect(out).toEqual({
      Authorization: REDACTED,
      list: [{ deep: { Customer_Email: REDACTED, note: 'oi [email]' } }],
      n: 1,
    });
    expect(scrubText('sem e-mail')).toBe('sem e-mail');
  });
});
