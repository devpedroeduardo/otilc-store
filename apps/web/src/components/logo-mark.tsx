import { brandAsset, getBrand } from '@/lib/brand';
import { LiveEye } from './live-eye-lazy';

/**
 * A logo do cabeçalho e do rodapé. Com `liveEye`, o olho vivo pequeno ao lado do wordmark; sem
 * ele, o `logo` da marca.
 */
export function LogoMark({ height = 28 }: { height?: number }) {
  const brand = getBrand();
  const { assets, copy, features } = brand;
  if (features.liveEye && assets.wordmark) {
    return (
      <span className="logo-mark" style={{ height }}>
        <LiveEye variant="mark" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={brandAsset(brand, assets.wordmark)} alt={copy.logoAlt} width={309} height={120} />
      </span>
    );
  }
  return (
    <span className="logo-mark" style={{ height }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={brandAsset(brand, assets.logo)} alt={copy.logoAlt} />
    </span>
  );
}
