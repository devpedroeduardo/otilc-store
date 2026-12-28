import type { CSSProperties } from 'react';
import { EYE_LOWER, EYE_UPPER } from './eye-shape';

/** Traço de cada décimo da íris e o vão até o próximo, em centésimos da volta. */
const TICK = 8.4;
const GAP = 1.6;

/** `stroke-dasharray` que acende a íris até a nota, um traço por ponto. */
function litDashes(value: number): string {
  const parts: number[] = [];
  for (let i = 0; i < 10 && value > i; i++) {
    const lit = TICK * Math.min(1, value - i);
    parts.push(lit, i + 1 < 10 && value > i + 1 ? GAP : 100);
  }
  return parts.join(' ');
}

/** O olho da marca com a íris acesa até a nota. Só na loja, na página da peça. */
function ConditionEye({ value }: { value: number }) {
  const ring = {
    cx: 256,
    cy: 190,
    r: 47,
    pathLength: 100,
    fill: 'none',
    transform: 'rotate(-90 256 190)',
  };
  return (
    <svg className="cond-eye" viewBox="24 66 464 248" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="cond-lid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--bone)" />
          <stop offset=".45" stopColor="var(--ash)" />
          <stop offset=".7" stopColor="var(--steel)" />
          <stop offset="1" stopColor="var(--line-2)" />
        </linearGradient>
      </defs>
      <circle {...ring} className="off" strokeDasharray={`${TICK} ${GAP}`} />
      {value > 0 && <circle {...ring} className="on" strokeDasharray={litDashes(value)} />}
      <circle cx="256" cy="190" r="19" className="pupil" />
      <path d={EYE_UPPER} fill="url(#cond-lid)" />
      <path d={EYE_LOWER} fill="url(#cond-lid)" />
    </svg>
  );
}

/**
 * Condição de 0 a 10 das peças seminovas. No painel é a régua de dez barras; no card da loja, o CSS
 * troca a régua por um anel aceso até a nota (`--cond`), com o mesmo número ao lado.
 */
export function Condition({ value, large }: { value: number | null; large?: boolean }) {
  if (value === null) {
    return (
      <span className={`cond none${large ? ' lg' : ''}`}>
        {large && <ConditionEye value={10} />}
        NOVO
      </span>
    );
  }
  const bars = Array.from({ length: 10 }, (_, i) => {
    if (value >= i + 1) return 'on';
    if (value > i) return 'half';
    return '';
  });
  const label = value.toLocaleString('pt-BR');
  return (
    <span
      className={`cond${large ? ' lg' : ''}`}
      role="img"
      aria-label={`Condição ${label} de 10`}
      style={{ '--cond': value } as CSSProperties}
    >
      {large ? (
        <ConditionEye value={value} />
      ) : (
        <span className="bar" aria-hidden="true">
          {bars.map((cls, i) => (
            <i key={i} className={cls} />
          ))}
        </span>
      )}
      {label}
      <small className="muted">/10</small>
    </span>
  );
}

/** Leitura da nota de condição em palavras, para quem não conhece a régua. */
export function conditionLabel(value: number | null): string {
  if (value === null) return 'Nova, sem uso';
  if (value >= 9) return 'Quase sem sinais de uso';
  if (value >= 7) return 'Pouco usada, bem conservada';
  if (value >= 5) return 'Sinais de uso visíveis';
  return 'Bastante usada, ver fotos';
}
