import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Disclosure } from '../ui/Disclosure';
import { FormField } from '../ui/FormField';
import { SectionHead } from '../ui/SectionHead';
import { SectionState, StateBlock } from '../ui/StateBlock';
import { useConfirm } from '../ui/Confirm';
import { useToast } from '../ui/Toast';
import {
  INTEGRATION_KEY_GROUPS, KNOWN_KEY_NAMES, keyNameProblem, normaliseKeyName, type IntegrationKeyInfo,
} from '../../config/integrationKeys';
import { IntegrationKeysService, isKeysNotSetUp, type IntegrationKeyStatus } from '../../services/integrationKeys.service';
import { errorDetail, errorMessage } from '../../utils/errors';
import { formatDateTime } from '../../utils/format';

interface Editing {
  info: IntegrationKeyInfo;
  /** true for "Add another key": the name is typed too */
  custom?: boolean;
  replacing: boolean;
}

/** One line under a key: set or not, and who set it when. Never the value. */
export function keyStatusText(status: IntegrationKeyStatus | undefined): string {
  if (!status) return 'Not set here';
  const ends = status.hint ? ` · ends ${status.hint}` : '';
  const by = status.updatedBy ? ` by ${status.updatedBy}` : '';
  return `Set${ends} · ${formatDateTime(status.updatedAt)}${by}`;
}

/**
 * Keys for outside services, set from the dashboard. Values go straight to the
 * server's Vault and are never shown again; only a platform owner can change them.
 */
export function IntegrationKeys({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [keys, setKeys] = useState<IntegrationKeyStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setKeys(await IntegrationKeysService.list());
      setNotSetUp(false);
    } catch (err) {
      if (isKeysNotSetUp(err)) setNotSetUp(true);
      else setError(errorMessage(err, 'load the keys'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const byName = useMemo(() => new Map(keys.map((k) => [k.name, k])), [keys]);
  const others = keys.filter((k) => !KNOWN_KEY_NAMES.has(k.name));
  const total = KNOWN_KEY_NAMES.size;
  const setCount = keys.filter((k) => KNOWN_KEY_NAMES.has(k.name)).length;

  const open = (info: IntegrationKeyInfo, custom = false) => {
    setEditing({ info, custom, replacing: byName.has(info.name) });
    setName(custom ? '' : info.name);
    setValue('');
    setFieldError(undefined);
  };
  const close = () => { if (!saving) { setEditing(null); setValue(''); } };

  const save = async () => {
    if (!editing) return;
    const keyName = editing.custom ? normaliseKeyName(name) : editing.info.name;
    const problem = keyNameProblem(keyName);
    if (problem) { setFieldError(problem); return; }
    if (!value.trim()) { setFieldError('Enter the key.'); return; }
    if (editing.info.warning && byName.has(keyName)) {
      const ok = await confirm({ title: `Replace ${editing.info.label.toLowerCase()}?`, consequence: editing.info.warning, confirmLabel: 'Replace key', danger: true });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await IntegrationKeysService.set(keyName, value);
      setEditing(null);
      setValue('');
      toast.success('Key saved', { description: `${keyName} reaches the server within a minute.` });
      await load();
    } catch (err) {
      toast.error('Key not saved', { description: errorDetail(err) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (info: IntegrationKeyInfo) => {
    const ok = await confirm({
      title: `Remove ${info.name}?`,
      consequence: info.warning
        ?? 'The server goes back to the value set in Cloudflare, if there is one. If not, this service stops working until a key is set.',
      confirmLabel: 'Remove key',
      danger: true,
    });
    if (!ok) return;
    try {
      await IntegrationKeysService.remove(info.name);
      toast.success('Key removed');
      await load();
    } catch (err) {
      toast.error('Key not removed', { description: errorDetail(err) });
    }
  };

  const row = (info: IntegrationKeyInfo) => {
    const status = byName.get(info.name);
    return (
      <li key={info.name} className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
        <div className="min-w-0 flex-1 basis-48">
          <p className="m-0 font-medium text-ink">{info.label}</p>
          <p className="m-0 break-all font-mono text-[11px] text-ink-3">{info.name}</p>
          <p className={`m-0 mt-1 text-xs ${status ? 'text-ink-2' : 'text-ink-3'}`}>{keyStatusText(status)}</p>
        </div>
        {canEdit && (
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" className="btn-sm" onClick={() => open(info)}>{status ? 'Replace' : 'Set key'}</Button>
            {status && <Button variant="ghost" className="btn-sm" onClick={() => remove(info)}>Remove</Button>}
          </div>
        )}
      </li>
    );
  };

  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" aria-labelledby="integration-keys-title">
      <SectionHead
        id="integration-keys-title"
        title="Keys"
        sub={notSetUp ? 'Keys for Paystack, OPay, Moniepoint and other services' : `${setCount} of ${total} set here. Values are locked away on the server and never shown again.`}
        actions={canEdit && !notSetUp ? <Button variant="outline" className="btn-sm" onClick={() => open({ name: '', label: 'Another key' }, true)}>Add another key</Button> : undefined}
      />
      {notSetUp ? (
        <StateBlock
          variant="unavailable"
          compact
          title="Keys aren't set up in the database yet"
          body="Run step 18 (integration keys) in the Supabase SQL editor, then refresh this page."
        />
      ) : (
        <SectionState loading={loading} error={error} onRetry={load}>
          <div className="[&>*+*]:mt-2">
            {INTEGRATION_KEY_GROUPS.map((group) => {
              const done = group.keys.filter((k) => byName.has(k.name)).length;
              return (
                <Disclosure key={group.id} summary={`${group.title} · ${done} of ${group.keys.length} set`}>
                  <p className="m-0 text-xs text-ink-3">{group.usedFor}</p>
                  <ul className="m-0 list-none divide-y divide-line p-0">{group.keys.map(row)}</ul>
                </Disclosure>
              );
            })}
            {others.length > 0 && (
              <Disclosure summary={`Other keys · ${others.length} set`}>
                <ul className="m-0 list-none divide-y divide-line p-0">{others.map((k) => row({ name: k.name, label: k.name }))}</ul>
              </Disclosure>
            )}
          </div>
          <p className="m-0 mt-3 text-xs text-ink-3">
            A key set here is used instead of the one in Cloudflare. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY stay in Cloudflare.
            {!canEdit && ' Only a platform owner can change keys.'}
          </p>
        </SectionState>
      )}

      <Dialog
        open={editing !== null}
        onClose={close}
        title={editing?.custom ? 'Add another key' : `${editing?.replacing ? 'Replace' : 'Set'} ${editing?.info.label.toLowerCase() ?? 'key'}`}
        description={editing?.custom ? 'For a service that needs a key by name, like BACHS_API_KEY.' : editing?.info.name}
        footer={<>
          <Button variant="ghost" onClick={close} disabled={saving}>Cancel</Button>
          <Button onClick={save} loading={saving}>Save key</Button>
        </>}
      >
        {editing && (
          <form className="[&>*+*]:mt-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {editing.custom && (
              <FormField id="integration-key-name" label="Key name" value={name} onChange={(v) => { setName(v); setFieldError(undefined); }}
                placeholder="BACHS_API_KEY" autoComplete="off" hint="Capital letters, numbers and _" />
            )}
            <FormField
              id="integration-key-value"
              label={editing.info.plain ? 'Value' : 'Key'}
              type={editing.info.plain ? 'text' : 'password'}
              value={value}
              onChange={(v) => { setValue(v); setFieldError(undefined); }}
              autoComplete="off"
              hint={editing.info.hint ?? (editing.replacing ? 'The old value is replaced. It can\'t be shown.' : undefined)}
              error={fieldError}
            />
            {editing.info.warning && <p className="m-0 text-xs text-warn-ink" role="note">{editing.info.warning}</p>}
          </form>
        )}
      </Dialog>
    </section>
  );
}
