import { cardDeclineCodeSchema } from '@otilc/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isKnownDeclineDetail, toDeclineCode } from './card-decline';

describe('toDeclineCode (spec-045)', () => {
  it.each([
    ['insufficient_amount', 'INSUFFICIENT_FUNDS'],
    ['card_insufficient_amount', 'INSUFFICIENT_FUNDS'],
    ['amount_limit_exceeded', 'INSUFFICIENT_FUNDS'],
    ['bad_filled_card_data', 'INVALID_DATA'],
    ['invalid_card_token', 'INVALID_DATA'],
    ['rejected_by_issuer', 'REJECTED_BY_BANK'],
    ['required_call_for_authorize', 'CALL_FOR_AUTHORIZE'],
    ['invalid_installments', 'INVALID_INSTALLMENTS'],
    ['processing_error', 'TRY_AGAIN'],
  ])('%s → %s', (detail, code) => {
    expect(toDeclineCode(detail)).toBe(code);
    expect(isKnownDeclineDetail(detail)).toBe(true);
  });

  it.each([
    'high_risk',
    'card_disabled',
    'max_attempts_exceeded',
    'cc_rejected_3ds_challenge',
    'failed',
    'detalhe_novo',
  ])('%s → TRY_OTHER_CARD', (detail) => {
    expect(toDeclineCode(detail)).toBe('TRY_OTHER_CARD');
  });

  it('sem detalhe → TRY_OTHER_CARD; nomes do Object.prototype não viram código', () => {
    expect(toDeclineCode(null)).toBe('TRY_OTHER_CARD');
    expect(toDeclineCode('constructor')).toBe('TRY_OTHER_CARD');
    expect(isKnownDeclineDetail(null)).toBe(false);
  });

  it('todo código devolvido é do contrato, e o CHECK do banco lista os mesmos 7', () => {
    for (const detail of ['insufficient_amount', 'processing_error', 'x']) {
      expect(cardDeclineCodeSchema.safeParse(toDeclineCode(detail)).success).toBe(true);
    }
    const sql = readFileSync(join(__dirname, '../../drizzle/0010_cartao_credito.sql'), 'utf8');
    const check = /"payments_decline_code_valid" CHECK \(.*IN \(([^)]*)\)\)/.exec(sql);
    expect(check).not.toBeNull();
    const codes = check![1].split(',').map((c) => c.trim().replace(/'/g, ''));
    expect(codes.sort()).toEqual([...cardDeclineCodeSchema.options].sort());
  });
});
