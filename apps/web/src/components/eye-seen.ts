/**
 * Marca da aba: esta visita já viu o olho da home se abrir. Fica fora do live-eye.tsx porque o
 * layout (servidor) também usa a chave, no script que roda antes da primeira pintura.
 */
export const EYE_SEEN_KEY = 'eye-seen:v1';

/** Avisa o olho do cabeçalho que uma peça entrou no carrinho. */
export const PIECE_ADDED_EVENT = 'store:piece-added';
