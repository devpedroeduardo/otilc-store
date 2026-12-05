import type { Metadata, Viewport } from 'next';
import { CartProvider } from '@/components/cart-context';
import { brandAsset, brandFontsHref, cartStorageKey, getBrand, paletteCss } from '@/lib/brand';
import './globals.css';

export function generateMetadata(): Metadata {
  const brand = getBrand();
  const { copy, assets } = brand;
  return {
    title: { default: copy.siteTitle, template: copy.siteTitleTemplate },
    description: copy.siteDescription,
    icons: {
      icon: brandAsset(brand, assets.favicon),
      apple: brandAsset(brand, assets.appleTouchIcon),
    },
  };
}

export function generateViewport(): Viewport {
  return { themeColor: getBrand().palette.themeColor };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const brand = getBrand();
  const fonts = brandFontsHref(brand);
  return (
    <html lang="pt-BR" data-brand={brand.slug}>
      <head>
        <style dangerouslySetInnerHTML={{ __html: paletteCss(brand) }} />
        {fonts && (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
            {/* eslint-disable-next-line @next/next/no-page-custom-font */}
            <link rel="stylesheet" href={fonts} />
          </>
        )}
      </head>
      <body>
        <CartProvider storageKey={cartStorageKey(brand)}>{children}</CartProvider>
      </body>
    </html>
  );
}
