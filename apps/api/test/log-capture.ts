import type { DestinationStream } from 'pino';

/** Uma linha de log JSON já parseada. */
export type LogLine = Record<string, unknown>;

/**
 * Destino do pino que guarda as linhas em memória (spec-040). `raw` mantém o texto exato que
 * sairia no stdout, para os testes de redact procurarem valores sensíveis nele.
 */
export interface LogCapture {
  stream: DestinationStream;
  lines: LogLine[];
  raw: () => string;
  clear: () => void;
}

export function captureLogs(): LogCapture {
  const chunks: string[] = [];
  const lines: LogLine[] = [];
  return {
    stream: {
      write(chunk: string) {
        chunks.push(chunk);
        for (const text of chunk.split('\n')) {
          if (text.trim()) lines.push(JSON.parse(text) as LogLine);
        }
      },
    },
    lines,
    raw: () => chunks.join(''),
    clear: () => {
      chunks.length = 0;
      lines.length = 0;
    },
  };
}
