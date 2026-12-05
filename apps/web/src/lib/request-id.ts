import { headers } from 'next/headers';
import { REQUEST_ID_HEADER, setRequestIdProvider } from './correlation';

/** Id da requisição em curso (posto pelo middleware). Fora de uma requisição, devolve undefined. */
export async function getRequestId(): Promise<string | undefined> {
  try {
    return (await headers()).get(REQUEST_ID_HEADER) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Liga a leitura do cabeçalho às chamadas à API (ver `currentRequestId`). Só no servidor. */
export function registerRequestIdProvider(): void {
  setRequestIdProvider(getRequestId);
}
