import type { CardDeclineCode } from '@otilc/shared';

/**
 * `status_detail` de recusa da API de Orders (tabelas "Status da order" e "Status da transação" da
 * documentação do Mercado Pago) para o código curto do contrato. O que não está aqui, inclusive
 * `high_risk`, `card_disabled`, `max_attempts_exceeded` e o genérico `failed`, vira
 * `TRY_OTHER_CARD`.
 */
const declineCodes = new Map<string, CardDeclineCode>(
  Object.entries({
    insufficient_amount: 'INSUFFICIENT_FUNDS',
    card_insufficient_amount: 'INSUFFICIENT_FUNDS',
    amount_limit_exceeded: 'INSUFFICIENT_FUNDS',
    bad_filled_card_data: 'INVALID_DATA',
    invalid_card_token: 'INVALID_DATA',
    rejected_by_issuer: 'REJECTED_BY_BANK',
    required_call_for_authorize: 'CALL_FOR_AUTHORIZE',
    invalid_installments: 'INVALID_INSTALLMENTS',
    processing_error: 'TRY_AGAIN',
  } satisfies Record<string, CardDeclineCode>),
);

export function toDeclineCode(statusDetail: string | null): CardDeclineCode {
  return (statusDetail !== null && declineCodes.get(statusDetail)) || 'TRY_OTHER_CARD';
}

/** `status_detail` que a tabela acima conhece, para o log não tratar como novidade. */
export function isKnownDeclineDetail(statusDetail: string | null): boolean {
  return statusDetail !== null && declineCodes.has(statusDetail);
}
