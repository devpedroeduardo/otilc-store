'use client';

import { useEffect } from 'react';
import { reportError } from '@/lib/report-error';

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportError(error);
  }, [error]);

  // Sem detalhe técnico na tela: a mensagem do erro só vai ao Sentry, quando ele está ligado.
  return (
    <div className="store">
      <main id="conteudo" className="wrap lost" role="alert">
        <h1 className="page-title">Algo deu errado</h1>
        <p>Não conseguimos carregar esta página agora. Tente de novo em instantes.</p>
        <button type="button" className="btn btn-solid" onClick={() => reset()}>
          Tentar de novo
        </button>
      </main>
    </div>
  );
}
