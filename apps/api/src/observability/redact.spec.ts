import pino from 'pino';
import { captureLogs } from '../../test/log-capture';
import { basePinoOptions } from './logger';
import { isCpf, maskEmail, REDACTED, redactValue, scrubText, SENSITIVE_KEYS } from './redact';

/** Mensagens de erro com telefone ou credencial em texto livre, em vários formatos. */
const LEAKY_MESSAGES = [
  'cliente (11) 91234-5678 sem resposta',
  'cliente 11 91234-5678 sem resposta',
  'cliente +55 11 91234-5678 sem resposta',
  'cliente +5511912345678 sem resposta',
  'cliente 11912345678 sem resposta',
  'cliente 91234-5678 sem resposta',
  'cliente 3456-7890 sem resposta',
  'MP recusou Authorization: Bearer teste-bearer-0123456789',
  'GET /v1/orders?access_token=teste-query-token falhou',
  'resposta com token: teste-token-no-texto',
  'assinatura inválida x-signature: ts=1700000000,v1=teste-assinatura-hex',
  'chave APP_USR-0000000000000000-teste-ficticia rejeitada',
  'cookie admin_session=teste-sessao-Zk3pQ9vLx2mN8aB7 expirado',
  'Cookie: admin_session=teste-sessao-cabecalho; outra=teste-outro-cookie',
  'cpf 123.456.789-09 recusado',
  'cpf 12345678909 recusado',
  'MP respondeu {"access_token":"teste-json-token","status":401}',
  'MP respondeu {"x-signature":"ts=1700000000,v1=teste-sig-json"}',
  'falha ao cobrar o cliente +55 85 98888-0000',
];

/** O que não pode sobrar de LEAKY_MESSAGES depois do redact. */
const LEAKED_VALUES = [
  /91234[\s.-]?5678/,
  /3456-7890/,
  /teste-bearer/,
  /teste-query-token/,
  /teste-token-no-texto/,
  /teste-assinatura-hex/,
  /APP_USR-0000/,
  /teste-sessao/,
  /teste-outro-cookie/,
  /123\.456\.789-09/,
  /12345678909/,
  /teste-json-token/,
  /teste-sig-json/,
  /98888-0000/,
];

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

  it('tira telefones e credenciais de err.message e de mensagens de texto', () => {
    const logs = captureLogs();
    const logger = pino(basePinoOptions('info'), logs.stream);
    for (const message of LEAKY_MESSAGES) {
      logger.error({ err: new Error(message) }, 'erro');
      logger.warn(`Falha: ${message}`);
    }

    const raw = logs.raw();
    for (const leaked of LEAKED_VALUES) expect(raw).not.toMatch(leaked);
    expect(raw).toContain('[telefone]');
    expect(raw).toContain('[cpf]');
    expect(raw).toContain('[redacted]');
  });

  it('não apaga ids, números de pedido, valores e datas do texto', () => {
    const text =
      'Pedido 1042 (550e8400-e29b-41d4-a716-446655440000), pagamento 1234567890, ' +
      'pagamento 12345678901, total 12990, em 2026-12-05T21:01:02.123Z';
    expect(isCpf('12345678901')).toBe(false);
    expect(scrubText(text)).toBe(text);
  });

  it('isCpf confere os dígitos verificadores', () => {
    expect(isCpf('12345678909')).toBe(true);
    expect(isCpf('52998224725')).toBe(true);
    expect(isCpf('12345678901')).toBe(false);
    expect(isCpf('11111111111')).toBe(false);
    expect(isCpf('1234567890')).toBe(false);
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
