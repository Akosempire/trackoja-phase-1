import { tableBleed, textareaClass } from '../../../components/platform/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PlatformAdminService,
  type NotificationTemplate,
  type PlatformSetting,
} from '../../../services/platformAdmin.service';
import { usePlatform } from '../../../components/platform/PlatformContext';
import { PlatformPageHead, RefreshButton } from '../../../components/platform/PlatformPageHead';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { DataTable, type DataTableColumn } from '../../../components/ui/DataTable';
import { Dialog } from '../../../components/ui/Dialog';
import { IntegrationsSection } from '../../../components/platform/IntegrationsSection';
import { SectionHead } from '../../../components/ui/SectionHead';
import { SectionState } from '../../../components/ui/StateBlock';
import { StatusBadge } from '../../../components/ui/StatusBadge';
import { useToast } from '../../../components/ui/Toast';
import { PLATFORM_AREAS } from '../../../config/platformAreas';
import { formatDateTime, formatRelative } from '../../../utils/format';
import { errorDetail } from '../../../utils/errors';

const AREA = PLATFORM_AREAS.find((area) => area.id === 'settings')!;

const TEMPLATE_CHANNELS = ['email', 'sms', 'in_app'] as const;

/** Categories are grouped by whether the platform behaves according to them. */
const GROUPS: { id: string; title: string; categories: string[] }[] = [
  {
    id: 'operational',
    title: 'Operational configuration',
    categories: ['payments', 'activation', 'developer', 'notifications', 'general'],
  },
  {
    id: 'branding',
    title: 'Branding and content',
    categories: ['products'],
  },
];

const CATEGORY_LABEL: Record<string, string> = {
  payments: 'Billing and payments',
  activation: 'Activation keys',
  developer: 'Developer mode',
  notifications: 'Notifications',
  general: 'General',
  products: 'Product visibility',
};

/** The string a control starts from for a stored JSON value. */
function controlValue(sample: unknown): string {
  if (typeof sample === 'string') return sample;
  if (typeof sample === 'boolean') return sample ? 'true' : 'false';
  if (typeof sample === 'number') return String(sample);
  return JSON.stringify(sample);
}

type ParseResult = { value: unknown; error?: undefined } | { value?: undefined; error: string };

/**
 * Parses one control back into the JSON the server will accept.
 *
 * set_platform_setting() requires the replacement to have the same jsonb type as
 * the stored value, so the parse is driven by the existing value rather than by
 * guessing from the text.
 */
function parseLike(raw: string, sample: unknown): ParseResult {
  if (sample === null) {
    return {
      error:
        'This value is stored as null. The server refuses a null value, so it cannot be rewritten from this screen.',
    };
  }
  if (typeof sample === 'boolean') {
    if (raw !== 'true' && raw !== 'false') return { error: 'Choose true or false.' };
    return { value: raw === 'true' };
  }
  if (typeof sample === 'number') {
    if (raw.trim() === '') return { error: 'Enter a number.' };
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return { error: 'Enter a valid number.' };
    return { value: parsed };
  }
  if (typeof sample === 'string') return { value: raw };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: 'Enter valid JSON with the same shape as the stored value.' };
  }
  if (Array.isArray(sample)) {
    if (!Array.isArray(parsed)) return { error: 'The stored value is a list, so the replacement must be a list.' };
    return { value: parsed };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { error: 'The stored value is an object, so the replacement must be an object.' };
  }
  return { value: parsed };
}

/** One editable control for a stored JSON value. */
function ValueControl({
  id,
  label,
  sample,
  value,
  disabled,
  hideLabel,
  onChange,
}: {
  id: string;
  label: string;
  sample: unknown;
  value: string;
  disabled: boolean;
  /** Used where the setting key is already the row title, so the label is repeated
   *  visually; it stays in the accessibility tree either way. */
  hideLabel?: boolean;
  onChange: (value: string) => void;
}) {
  // The label element may wrap a paragraph for a null value, so it is only used
  // for the control branches below and rendered separately there.
  const labelClass = hideLabel ? 'sr-only' : 'text-[13px] font-medium text-ink-2';

  if (sample === null) {
    return (
      <p className="m-0 break-words text-[13px] text-ink-3" id={id}>
        {hideLabel ? 'Value' : label}: stored as null and cannot be rewritten here.
      </p>
    );
  }

  if (typeof sample === 'boolean') {
    return (
      <>
        <label className={labelClass} htmlFor={id}>
          {label}
        </label>
        <select
          id={id}
          className="block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 cursor-pointer pr-8"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      </>
    );
  }

  return (
    <>
      <label className={labelClass} htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className={typeof sample === 'number' ? 'block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15' : 'block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 font-mono'}
        type={typeof sample === 'number' ? 'number' : 'text'}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </>
  );
}

interface TemplateDraft {
  /** Null while creating, so the key stays editable only for a new template. */
  existingKey: string | null;
  key: string;
  name: string;
  channel: string;
  subject: string;
  body: string;
  status: string;
}

export default function SettingsArea() {
  const toast = useToast();
  const { can } = usePlatform();
  const canManage = can('platform:manage_settings');

  const [settings, setSettings] = useState<PlatformSetting[]>([]);
  const [templates, setTemplates] = useState<NotificationTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const [templateDraft, setTemplateDraft] = useState<TemplateDraft | null>(null);
  const [templateFormError, setTemplateFormError] = useState<string | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setTemplateError(null);

    const [settingsResult, templatesResult] = await Promise.allSettled([
      PlatformAdminService.listSettings(),
      PlatformAdminService.listNotificationTemplates(),
    ]);

    if (settingsResult.status === 'fulfilled') {
      setSettings(settingsResult.value);
    } else {
      setSettings([]);
      setError(
        settingsResult.reason instanceof Error
          ? settingsResult.reason.message
          : 'Could not load platform settings.',
      );
    }

    if (templatesResult.status === 'fulfilled') {
      setTemplates(templatesResult.value);
    } else {
      setTemplates([]);
      setTemplateError(
        templatesResult.reason instanceof Error
          ? templatesResult.reason.message
          : 'Could not load notification templates.',
      );
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Builds the JSON to write for a setting.
   *
   * An object keeps its shape: only keys the stored value already declares are
   * read from the drafts, which mirrors the server rule that a setting cannot gain
   * a key through this function.
   */
  function encodeSetting(setting: PlatformSetting): ParseResult {
    const value = setting.value;

    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const objectKey of Object.keys(record)) {
        const raw = drafts[`${setting.key}::${objectKey}`] ?? controlValue(record[objectKey]);
        const parsed = parseLike(raw, record[objectKey]);
        if (parsed.error) return { error: `${objectKey}: ${parsed.error}` };
        next[objectKey] = parsed.value;
      }
      return { value: next };
    }

    const raw = drafts[setting.key] ?? controlValue(value);
    return parseLike(raw, value);
  }

  async function saveSetting(setting: PlatformSetting) {
    const encoded = encodeSetting(setting);
    if (encoded.error) {
      setRowErrors((current) => ({ ...current, [setting.key]: encoded.error as string }));
      return;
    }

    setSavingKey(setting.key);
    setRowErrors((current) => {
      const next = { ...current };
      delete next[setting.key];
      return next;
    });

    try {
      await PlatformAdminService.setSetting(setting.key, encoded.value);
      toast.success(`${setting.key} saved`, { description: 'Written to the audit trail.' });
      // The stored value is the authority, so it is re-read rather than assumed.
      await load();
      setDrafts((current) => {
        const next = { ...current };
        for (const key of Object.keys(next)) {
          if (key === setting.key || key.startsWith(`${setting.key}::`)) delete next[key];
        }
        return next;
      });
    } catch (cause) {
      // The server's own refusal, verbatim: it names the rule that was broken.
      setRowErrors((current) => ({
        ...current,
        [setting.key]: errorDetail(cause),
      }));
    } finally {
      setSavingKey(null);
    }
  }

  function isDirty(setting: PlatformSetting): boolean {
    const value = setting.value;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      return Object.keys(record).some((objectKey) => {
        const draft = drafts[`${setting.key}::${objectKey}`];
        return draft !== undefined && draft !== controlValue(record[objectKey]);
      });
    }
    const draft = drafts[setting.key];
    return draft !== undefined && draft !== controlValue(value);
  }

  const grouped = useMemo(() => {
    const known = new Set(GROUPS.flatMap((group) => group.categories));
    const leftovers = [...new Set(settings.map((setting) => setting.category))].filter(
      (category) => !known.has(category),
    );

    return [
      ...GROUPS.map((group) => ({
        ...group,
        entries: group.categories
          .map((category) => ({
            category,
            rows: settings.filter((setting) => setting.category === category),
          }))
          .filter((entry) => entry.rows.length > 0),
      })),
      // Categories this build does not know are shown rather than hidden, so a row
      // added to the table by hand can never be invisible on this screen.
      ...(leftovers.length > 0
        ? [
            {
              id: 'other',
              title: 'Other categories',
              entries: leftovers.map((category) => ({
                category,
                rows: settings.filter((setting) => setting.category === category),
              })),
            },
          ]
        : []),
    ];
  }, [settings]);

  const templateColumns = useMemo<DataTableColumn<NotificationTemplate>[]>(
    () => [
      {
        key: 'name',
        header: 'Template',
        label: '',
        sortValue: (row) => row.name.toLowerCase(),
        render: (row) => (
          <div>
            <span className="font-medium text-ink break-words">{row.name}</span>
            <p className="m-0 font-mono text-xs text-ink-3 break-words">{row.key}</p>
          </div>
        ),
      },
      {
        key: 'channel',
        header: 'Channel',
        sortValue: (row) => row.channel,
        render: (row) => <Badge tone="outline">{row.channel}</Badge>,
      },
      {
        key: 'subject',
        header: 'Subject',
        render: (row) => row.subject ?? <span className="m-0 block text-xs text-ink-3 break-words">Not set</span>,
      },
      {
        key: 'status',
        header: 'Status',
        sortValue: (row) => row.status,
        render: (row) => <StatusBadge status={row.status} />,
      },
      {
        key: 'updated',
        header: 'Last updated',
        sortValue: (row) => row.updatedAt ?? '',
        render: (row) =>
          row.updatedAt ? (
            <div>
              <span className="font-medium text-ink whitespace-nowrap">{formatDateTime(row.updatedAt)}</span>
              <p className="m-0 text-xs text-ink-3 whitespace-nowrap">{formatRelative(row.updatedAt)}</p>
            </div>
          ) : (
            <span className="m-0 block text-xs text-ink-3 break-words">—</span>
          ),
      },
      {
        key: 'actions',
        header: 'Actions',
        nowrap: true,
        render: (row) => (
          <Button
            variant="outline"
            className="btn-sm"
            disabled={!canManage}
            onClick={() =>
              setTemplateDraft({
                existingKey: row.key,
                key: row.key,
                name: row.name,
                channel: row.channel,
                subject: row.subject ?? '',
                body: row.body,
                status: row.status,
              })
            }
          >
            Edit
          </Button>
        ),
      },
    ],
    [canManage],
  );

  async function saveTemplate() {
    if (!templateDraft) return;
    const draft = templateDraft;

    if (!draft.key.trim()) {
      setTemplateFormError('A template key is required.');
      return;
    }
    if (!draft.name.trim()) {
      setTemplateFormError('A template name is required.');
      return;
    }
    if (!draft.body.trim()) {
      setTemplateFormError('A template body is required: the server refuses an empty one.');
      return;
    }

    setSavingTemplate(true);
    setTemplateFormError(null);
    try {
      await PlatformAdminService.upsertNotificationTemplate({
        key: draft.key.trim(),
        name: draft.name.trim(),
        channel: draft.channel,
        subject: draft.subject.trim() || null,
        body: draft.body,
        status: draft.status,
      });
      toast.success(`${draft.key.trim()} saved`, {
        description: 'Stored only; nothing sends it.',
      });
      setTemplateDraft(null);
      await load();
    } catch (cause) {
      setTemplateFormError(errorDetail(cause));
    } finally {
      setSavingTemplate(false);
    }
  }

  return (
    <>
      <PlatformPageHead
        area={AREA}
        description={
          canManage
            ? 'Payment and email keys, platform settings and email templates.'
            : 'View platform settings. Ask a platform owner for editing access.'
        }
        actions={<RefreshButton onClick={load} loading={loading} />}
      />

      <IntegrationsSection />

      {/* ── Settings by category ────────────────────────────────────── */}
      {error && (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border px-4 py-3 text-[13px] break-words border-danger/30 bg-danger-soft" role="alert">
          <div>
            <p className="m-0 text-sm font-semibold text-ink">Platform settings could not be loaded</p>
            <p className="m-0 text-[13px] text-ink-2">{error}</p>
          </div>
        </div>
      )}

      {grouped.filter((group) => group.entries.length > 0 || (loading && settings.length === 0)).map((group) => (
        <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" key={group.id} aria-labelledby={`settings-${group.id}`}>
          <SectionHead id={`settings-${group.id}`} title={group.title} />

          {loading && settings.length === 0 ? (
            <SectionState loading onRetry={load}>
              {null}
            </SectionState>
          ) : group.entries.length === 0 ? (
            <p className="m-0 mt-0.5 text-[13px] text-ink-3">No settings are stored in this group.</p>
          ) : (
            group.entries.map((entry) => {
              const label = CATEGORY_LABEL[entry.category];
              return (
                <div key={entry.category}>
                  <h3 className="m-0 text-[13px] font-semibold text-ink-2">{label ?? entry.category}</h3>

                  <ul className="m-0 mt-2 flex list-none flex-col divide-y divide-line border-t border-line p-0 [&>li:first-child]:pt-4">
                    {entry.rows.map((setting) => {
                      const value = setting.value;
                      const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
                      const busyRow = savingKey === setting.key;
                      const rowError = rowErrors[setting.key];

                      return (
                        <li className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0 md:flex-row md:items-start md:justify-between" key={setting.key}>
                          <div className="min-w-0 flex-1">
                            <p className="m-0 text-sm font-medium text-ink break-words">
                              <span className="font-mono text-[0.92em]">{setting.key}</span>
                            </p>
                            <p className="m-0 mt-0.5 text-xs text-ink-3 break-words">
                              {setting.description ?? 'No description recorded for this setting.'}
                            </p>
                            <p className="m-0 mt-0.5 text-xs text-ink-3 break-words">
                              Last updated {formatDateTime(setting.updatedAt)}
                              {setting.updatedAt ? ` (${formatRelative(setting.updatedAt)})` : ''}
                            </p>
                            {isObject && (
                              <p className="m-0 mt-0.5 text-xs text-ink-3 break-words">
                                Only options the stored object already defines can be changed; a new one needs a
                                migration.
                              </p>
                            )}

                            {rowError && (
                              <p className="m-0 text-xs text-danger" role="alert">
                                {rowError}
                              </p>
                            )}
                          </div>

                          <div className="flex min-w-0 flex-wrap items-end gap-2 md:w-[360px] md:shrink-0 md:flex-nowrap">
                            {isObject ? (
                              // One control per key the stored object already defines.
                              // A new option has to arrive by migration, because the
                              // server refuses a key the stored object does not define.
                              Object.keys(value as Record<string, unknown>).map((objectKey) => (
                                <div className="flex min-w-0 flex-col gap-1.5" key={objectKey}>
                                  <ValueControl
                                    id={`setting-${setting.key}-${objectKey}`}
                                    label={objectKey}
                                    sample={(value as Record<string, unknown>)[objectKey]}
                                    value={
                                      drafts[`${setting.key}::${objectKey}`] ??
                                      controlValue((value as Record<string, unknown>)[objectKey])
                                    }
                                    disabled={!canManage || busyRow}
                                    onChange={(next) =>
                                      setDrafts((current) => ({
                                        ...current,
                                        [`${setting.key}::${objectKey}`]: next,
                                      }))
                                    }
                                  />
                                </div>
                              ))
                            ) : (
                              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                              <ValueControl
                                id={`setting-${setting.key}`}
                                label={setting.key}
                                sample={value}
                                value={drafts[setting.key] ?? controlValue(value)}
                                disabled={!canManage || busyRow}
                                hideLabel
                                onChange={(next) =>
                                  setDrafts((current) => ({ ...current, [setting.key]: next }))
                                }
                              />
                              </div>
                            )}

                            {canManage ? (
                              <Button
                                loading={busyRow}
                                disabled={!isDirty(setting) || busyRow}
                                onClick={() => void saveSetting(setting)}
                              >
                                Save
                              </Button>
                            ) : (
                              <span className="m-0 break-words text-[13px] text-ink-3">Needs platform:manage_settings</span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          )}
        </section>
      ))}

      {/* ── Notification templates ──────────────────────────────────── */}
      <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" aria-labelledby="settings-templates">
        <SectionHead
          id="settings-templates"
          title="Notification templates"
          sub="Message text for emails to businesses. Sending is not switched on yet."
          actions={
            <Button
              variant="outline"
              className="btn-sm"
              disabled={!canManage}
              onClick={() =>
                setTemplateDraft({
                  existingKey: null,
                  key: '',
                  name: '',
                  channel: 'email',
                  subject: '',
                  body: '',
                  status: 'active',
                })
              }
            >
              New template
            </Button>
          }
        />

        <SectionState
          loading={loading && templates.length === 0 && !templateError}
          error={templateError}
          empty={templates.length === 0}
          emptyTitle="No notification templates"
          emptyBody="No rows. Anything created here is stored and never sent."
          onRetry={load}
        >
          <div className={tableBleed}>
            <DataTable
              columns={templateColumns}
              rows={templates}
              rowKey={(row) => row.id}
              caption="Notification templates"
              stacked
            />
          </div>
        </SectionState>
      </section>

      {/* ── Missing ─────────────────────────────────────────────────── */}

      {/* ── Template dialog ─────────────────────────────────────────── */}
      <Dialog
        open={templateDraft !== null}
        onClose={() => setTemplateDraft(null)}
        title={templateDraft?.existingKey ? `Edit ${templateDraft.existingKey}` : 'New notification template'}
        description="Saved now; used once email sending is switched on."
        footer={
          <>
            <Button variant="outline" onClick={() => setTemplateDraft(null)} disabled={savingTemplate}>
              Cancel
            </Button>
            <Button onClick={() => void saveTemplate()} loading={savingTemplate}>
              Save template
            </Button>
          </>
        }
      >
        {templateDraft && (
          <>
            <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border px-4 py-3 text-[13px] break-words border-warn/30 bg-warn-soft">
              <div>
                <p className="m-0 text-sm font-semibold text-ink">Stored, never sent</p>
                <p className="m-0 text-[13px] text-ink-2">
                  The one message this application can trigger — Supabase Auth&rsquo;s verification resend — does not read
                  this table, and the body is deliberately kept out of the audit trail.
                </p>
              </div>
            </div>

            <label className="text-[13px] font-medium text-ink-2" htmlFor="template-key">
              Key
            </label>
            <input
              id="template-key"
              className="block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 font-mono"
              value={templateDraft.key}
              // The RPC upserts on the key, so editing one here would insert a
              // second template instead of renaming this one.
              disabled={templateDraft.existingKey !== null || savingTemplate}
              onChange={(event) => setTemplateDraft({ ...templateDraft, key: event.target.value })}
            />
            {templateDraft.existingKey !== null && (
              <p className="m-0 text-xs text-ink-3">The key cannot be changed: the save is an upsert keyed on it.</p>
            )}

            <label className="text-[13px] font-medium text-ink-2" htmlFor="template-name">
              Name
            </label>
            <input
              id="template-name"
              className="block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15"
              value={templateDraft.name}
              disabled={savingTemplate}
              onChange={(event) => setTemplateDraft({ ...templateDraft, name: event.target.value })}
            />

            <label className="text-[13px] font-medium text-ink-2" htmlFor="template-channel">
              Channel
            </label>
            <select
              id="template-channel"
              className="block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 cursor-pointer pr-8"
              value={templateDraft.channel}
              disabled={savingTemplate}
              onChange={(event) => setTemplateDraft({ ...templateDraft, channel: event.target.value })}
            >
              {TEMPLATE_CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {channel.replace(/_/g, ' ')}
                </option>
              ))}
            </select>

            <label className="text-[13px] font-medium text-ink-2" htmlFor="template-subject">
              Subject (optional)
            </label>
            <input
              id="template-subject"
              className="block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15"
              value={templateDraft.subject}
              disabled={savingTemplate}
              onChange={(event) => setTemplateDraft({ ...templateDraft, subject: event.target.value })}
            />

            <label className="text-[13px] font-medium text-ink-2" htmlFor="template-body">
              Body
            </label>
            <textarea
              id="template-body"
              className={textareaClass}
              rows={6}
              value={templateDraft.body}
              disabled={savingTemplate}
              onChange={(event) => setTemplateDraft({ ...templateDraft, body: event.target.value })}
            />

            <label className="text-[13px] font-medium text-ink-2" htmlFor="template-status">
              Status
            </label>
            <select
              id="template-status"
              className="block h-10 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 cursor-pointer pr-8"
              value={templateDraft.status}
              disabled={savingTemplate}
              onChange={(event) => setTemplateDraft({ ...templateDraft, status: event.target.value })}
            >
              <option value="active">active</option>
              <option value="inactive">inactive</option>
            </select>

            {templateFormError && (
              <p className="m-0 text-xs text-danger" role="alert">
                {templateFormError}
              </p>
            )}
          </>
        )}
      </Dialog>
    </>
  );
}
