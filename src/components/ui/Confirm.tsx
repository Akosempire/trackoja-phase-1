import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from './Dialog';

export interface ConfirmOptions {
  /** A question naming the action: "Delete this product?" */
  title: string;
  /** What happens, plainly, including what it affects and whether it can be undone */
  consequence: ReactNode;
  /** Repeats the action: "Delete product" */
  confirmLabel: string;
  danger?: boolean;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/**
 * The in-app replacement for window.confirm: same look as every other dialog,
 * works in the installed app, and states the consequence.
 * const confirm = useConfirm(); if (!(await confirm({ ... }))) return;
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback<Confirm>((next) => {
    resolver.current?.(false);
    setOptions(next);
    return new Promise<boolean>((resolve) => { resolver.current = resolve; });
  }, []);

  const settle = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOptions(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog
        open={options !== null}
        onClose={() => settle(false)}
        onConfirm={() => settle(true)}
        title={options?.title ?? ''}
        consequence={options?.consequence}
        confirmLabel={options?.confirmLabel ?? 'Continue'}
        danger={options?.danger}
      />
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  // Outside the provider (tests, isolated renders) fall back to the browser so nothing breaks
  return confirm ?? (async (o) => window.confirm(`${o.title}\n\n${typeof o.consequence === 'string' ? o.consequence : ''}`));
}
