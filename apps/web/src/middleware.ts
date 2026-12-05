import { NextResponse, type NextRequest } from 'next/server';
import { REQUEST_ID_HEADER, resolveRequestId } from '@/lib/correlation';

/** Põe o id de correlação na renderização (cabeçalho da requisição) e na resposta. */
export function middleware(request: NextRequest) {
  const id = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_ID_HEADER, id);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(REQUEST_ID_HEADER, id);
  return response;
}

export const config = {
  // Fora: arquivos estáticos do build, imagens otimizadas, favicon e imagens/fontes de public/.
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|brands/|.*\\.(?:png|jpg|jpeg|gif|svg|webp|avif|ico|woff2?)$).*)',
  ],
};
