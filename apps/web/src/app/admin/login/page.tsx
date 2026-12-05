import type { Metadata } from 'next';
import { LoginForm } from '@/components/admin/login-form';
import { brandAsset, getBrand } from '@/lib/brand';
export const metadata: Metadata = {
  title: 'Acesso administrativo',
  robots: { index: false, follow: false },
};
export default function LoginPage() {
  const brand = getBrand();
  const { assets, copy, features } = brand;
  const eye = features.liveEye ? assets.eye : undefined;
  return (
    <main id="conteudo" className="login">
      <div className="login-art" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={brandAsset(brand, assets.logoSmall)}
          alt=""
          width={120}
          height={28}
          style={{ height: 28, width: 'auto', position: 'relative', alignSelf: 'flex-start' }}
        />
        {eye && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="brand-eye-static"
            src={brandAsset(brand, eye)}
            alt=""
            width={900}
            height={712}
          />
        )}
        {features.brandStory && (
          <h2>
            {copy.heroTitle}
            {copy.heroHighlight && (
              <>
                {' '}
                <em className="chrome-text">{copy.heroHighlight}</em>
              </>
            )}
          </h2>
        )}
      </div>
      <div className="login-side">
        <div className="login-box">
          <span className="muted">Painel da loja</span>
          <h1 className="page-title">Entrar</h1>
          <p className="muted" style={{ margin: 0 }}>
            {copy.adminLoginText}
          </p>
          <LoginForm />
        </div>
      </div>
    </main>
  );
}
