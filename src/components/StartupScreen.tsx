import { BrandMark } from './BrandMark';

/** Just the moving logo while the app opens; the words are only for screen readers */
export function StartupScreen() {
  return <main className="flex min-h-dvh items-center justify-center bg-canvas px-4" role="status" aria-live="polite" aria-busy="true">
    <BrandMark moving className="size-14" />
    <span className="sr-only">Opening your business…</span>
  </main>;
}
