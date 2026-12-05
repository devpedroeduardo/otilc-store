import type { Metadata } from 'next';
import { Checkout } from '@/components/checkout';
import { Flow } from '@/components/flow';
import { PageTransition } from '@/components/view-transition';
import { brandAsset, getBrand } from '@/lib/brand';

export const metadata: Metadata = { title: 'Carrinho' };

export default function CartPage() {
  const brand = getBrand();
  const eye = brand.features.liveEye ? brand.assets.eye : undefined;
  return (
    <PageTransition>
      <div className="wrap">
        <Flow current={0} />
        <h1 className="page-title">Carrinho</h1>
        <Checkout eyeSrc={eye ? brandAsset(brand, eye) : undefined} />
      </div>
    </PageTransition>
  );
}
