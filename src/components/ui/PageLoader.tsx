import { LogoLoader } from './LogoLoader';

/** While a page opens: the moving logo, centred where the page will be */
export function PageLoader() {
  return (
    <div className="mx-auto flex min-h-[60dvh] w-full max-w-[1120px] items-center justify-center px-4 sm:px-6 lg:px-8" aria-label="Loading page">
      <LogoLoader label="Loading page" />
    </div>
  );
}
