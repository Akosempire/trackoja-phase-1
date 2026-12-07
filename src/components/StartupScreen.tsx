import { APP_NAME } from '../config/brand';
import { BrandMark } from './BrandMark';

export function StartupScreen() {
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-canvas px-4 text-center" role="status" aria-live="polite" aria-busy="true">
    <BrandMark className="size-12 animate-pulse" />
    <div>
      <strong className="block text-[17px] font-semibold text-ink">{APP_NAME}</strong>
      <p className="m-0 mt-1 text-sm text-ink-3">Opening your business…</p>
    </div>
  </main>;
}
