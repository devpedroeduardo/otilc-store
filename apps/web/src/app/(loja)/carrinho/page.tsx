import type { Metadata } from 'next';
import { Checkout } from '@/components/checkout';
import { PageTransition } from '@/components/view-transition';
import { brandAsset, getBrand } from '@/lib/brand';
import '../compra.css';

export const metadata: Metadata = { title: 'Carrinho' };

export default function CartPage() {
  const brand = getBrand();
  const eye = brand.features.liveEye ? brand.assets.eye : undefined;
  return (
    <PageTransition>
      <div className="wrap">
        <h1 className="page-title">Carrinho</h1>
        <Checkout eyeSrc={eye ? brandAsset(brand, eye) : undefined} />
      </div>
    </PageTransition>
  );
}
