import type { Metadata, Viewport } from 'next';
import { CartProvider } from '@/components/cart-context';
import { brandAsset, brandFontsHref, cartStorageKey, getBrand, paletteCss } from '@/lib/brand';
import { EYE_SEEN_KEY } from '@/components/eye-seen';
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

/**
 * Antes da primeira pintura, diz ao CSS se esta visita (sessão da aba) já viu o olho se abrir.
 * Quem grava a marca é o live-eye.tsx. Sem armazenamento, a abertura só se repete.
 */
function eyeSeenScript(key: string): string {
  return `try{if(sessionStorage.getItem(${JSON.stringify(key)}))document.documentElement.dataset.eyeSeen=''}catch(e){}`;
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const brand = getBrand();
  const fonts = brandFontsHref(brand);
  return (
    // O script abaixo escreve data-eye-seen no <html> antes da hidratação.
    <html lang="pt-BR" data-brand={brand.slug} suppressHydrationWarning>
      <head>
        <style dangerouslySetInnerHTML={{ __html: paletteCss(brand) }} />
        {brand.features.liveEye && (
          <script dangerouslySetInnerHTML={{ __html: eyeSeenScript(EYE_SEEN_KEY) }} />
        )}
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
