import dynamic from 'next/dynamic';

/**
 * O olho vivo só é carregado quando a marca liga `features.liveEye`. Quem usa decide antes de
 * renderizar; na Loja Demo este módulo nem entra na página.
 */
export const LiveEye = dynamic(() => import('./live-eye').then((m) => m.LiveEye));
