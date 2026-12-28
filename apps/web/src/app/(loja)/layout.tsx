import { SiteFooter, SiteHeader } from '@/components/site-chrome';

export default function StoreLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="store">
      <SiteHeader />
      <main id="conteudo">{children}</main>
      <SiteFooter />
    </div>
  );
}
