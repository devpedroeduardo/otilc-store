'use client';

import { useEffect } from 'react';
import { reportError } from '@/lib/report-error';
import './globals.css';

// Substitui o layout raiz, então o CSS da marca (injetado lá) não existe aqui: as cores vêm
// dos tokens quando estão presentes e de um tom neutro quando não estão.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportError(error);
  }, [error]);

  return (
    <html lang="pt-BR">
      <body style={{ background: 'var(--ink, #111)', color: 'var(--bone, #eee)', margin: 0 }}>
        <main className="wrap lost" role="alert">
          <h1 className="page-title">Algo deu errado</h1>
          <p className="muted">
            Não conseguimos carregar esta página agora. Tente de novo em instantes.
          </p>
          <button type="button" className="btn btn-solid" onClick={() => reset()}>
            Tentar de novo
          </button>
        </main>
      </body>
    </html>
  );
}
