import { LogoLoader } from './LogoLoader';

/**
 * While a page opens: the page's shape stays (a title line where the title
 * goes), and the moving logo only shows if it takes longer than a blink, so
 * quick pages don't flash a loader.
 */
export function PageLoader() {
  return (
    <div className="mx-auto w-full max-w-[1120px] px-5 pb-28 pt-6 sm:px-6 lg:px-8 lg:pt-8" aria-label="Loading page">
      <div aria-hidden="true" className="mb-6 lg:mb-8">
        <span className="block h-3 w-24 rounded-full bg-tray" />
        <span className="mt-3 block h-9 w-[min(320px,70%)] rounded-lg bg-tray sm:h-11" />
      </div>
      <div className="loader-delayed flex min-h-[40dvh] items-center justify-center">
        <LogoLoader label="Loading page" />
      </div>
    </div>
  );
}
