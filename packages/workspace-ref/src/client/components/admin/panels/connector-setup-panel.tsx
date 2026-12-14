// packages/workspace-ref/src/client/components/admin/panels/connector-setup-panel.tsx
//
// SPEC-addendum-beta1-admin-dashboard-v0-1 §4.2 — Connectors / target systems.
// AMEND-nexus-admin-connector-wiring-v0-1-0 §6 — an admin adds, configures,
// credentials, diagnoses, disables, re-enables and removes a connector from
// this panel alone.
//
// What is listed is the SAVED connector manifest (admin catalog), joined to
// what the running platform loaded (connectors surface); see
// connector-form-model.ts. The add / edit form is generated from the field
// list each connector type's factory publishes, so the panel knows nothing
// about any one connector type. The panel validates nothing itself: the
// server's refusal lists every reason, and the panel prints them.
//
// Secrets: a secret_ref field holds a reference (`file:KEY`), never a value.
// A value typed into the "new value" input is sent once to the secret store
// under that key, then discarded; only presence is ever shown (OR-DASH-009).

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DATA_CLASS_ORDER,
  secretStoreKeyNameOf,
  type ConnectorConfigurationField,
  type DashboardSecretFieldStatus,
  type DashboardSurfaceStatus,
} from '@nexus/contracts';
import {
  AdminManifestTable,
  type ManifestTableColumn,
} from '../primitives/admin-manifest-table.js';
import { AdminManifestReadForm } from '../primitives/admin-manifest-read-form.js';
import { AdminSecretField } from '../primitives/admin-secret-field.js';
import { CONNECTORS_PLACEHOLDER } from '../placeholder/placeholder-data.js';
import { PanelChrome } from './_panel-chrome.js';
import type { AdminCatalog } from '../../../admin-catalog-api.js';
import {
  addConnector,
  deleteSecret,
  getSecretStatus,
  probeConnector,
  removeConnector,
  storeSecret,
  testConnector,
  updateConnector,
  type ConnectorProbeView,
  type ConnectorTestView,
  type WriterIssue,
} from '../../../admin-writer-api.js';
import {
  configurationFromFormValues,
  formValuesFromConfiguration,
  joinConnectorRows,
  parseList,
  type ConnectorFormValues,
  type ConnectorRow,
  type ConnectorRuntimeState,
  type LoadedConnectorEntry,
} from './connector-form-model.js';

interface Props {
  data?: DashboardSurfaceStatus;
  elevatedSessionId?: string;
  /** Saved manifest entries (disabled and not-yet-loaded ones included). */
  catalog?: AdminCatalog;
  onCatalogReload?: () => void;
}

interface ConnectorTypeView {
  readonly connectorType: string;
  readonly fields: readonly ConnectorConfigurationField[];
}

type TableRow = ConnectorRow & Record<string, unknown>;

interface Feedback {
  readonly type: 'success' | 'error';
  readonly msg: string;
  readonly details?: readonly WriterIssue[];
}

interface Draft {
  readonly mode: 'add' | 'edit';
  readonly connectorId: string;
  readonly connectorType: string;
  readonly allowedSystems: string;
  readonly dataClass: string;
  readonly values: ConnectorFormValues;
  /** Secret values typed this round, by field key. Sent once, never shown. */
  readonly secretValues: Readonly<Record<string, string>>;
}

type Diagnostic =
  | { readonly kind: 'probe'; readonly connectorId: string; readonly result: ConnectorProbeView }
  | { readonly kind: 'test'; readonly connectorId: string; readonly result: ConnectorTestView };

const COLUMNS: readonly ManifestTableColumn<TableRow>[] = [
  { key: 'connectorId', label: 'connectorId' },
  { key: 'connectorType', label: 'kind' },
  {
    key: 'allowedSystems',
    label: 'allowedSystems',
    render: v => (Array.isArray(v) ? v.join(', ') : '—'),
  },
  { key: 'dataClass', label: 'data class' },
];

const STATE_LABEL: Readonly<Record<ConnectorRuntimeState['kind'], string>> = {
  ready: 'ready',
  needs_setup: 'needs setup',
  disabled: 'disabled',
  restart_required: 'restart required',
};

const STATE_BADGE = {
  ready: 'ready',
  needs_setup: 'blocked',
  disabled: 'disabled',
  restart_required: 'partial',
} as const;

function runtimeSentence(runtime: ConnectorRuntimeState): string {
  switch (runtime.kind) {
    case 'ready':
      return 'Ready. Built and registered with the running platform.';
    case 'needs_setup':
      return `Needs setup: ${runtime.reason}`;
    case 'disabled':
      return 'Disabled in the saved manifest. Not loaded.';
    case 'restart_required':
      return runtime.note;
  }
}

function emptyDraft(types: readonly ConnectorTypeView[]): Draft {
  const first = types[0];
  return {
    mode: 'add',
    connectorId: '',
    connectorType: first?.connectorType ?? '',
    allowedSystems: '',
    dataClass: '',
    values: formValuesFromConfiguration(first?.fields ?? [], {}),
    secretValues: {},
  };
}

export function ConnectorSetupPanel({ data, elevatedSessionId, catalog, onCatalogReload }: Props) {
  const surface = data ?? CONNECTORS_PLACEHOLDER;
  const loaded = useMemo(
    () => (surface.currentConfiguredValue['entries'] as LoadedConnectorEntry[] | undefined) ?? [],
    [surface]
  );
  const connectorTypes = useMemo(
    () =>
      (surface.currentConfiguredValue['connectorTypes'] as ConnectorTypeView[] | undefined) ?? [],
    [surface]
  );
  const rows = useMemo<TableRow[]>(
    () => joinConnectorRows(catalog?.allConnectors ?? null, loaded).map(row => ({ ...row })),
    [catalog, loaded]
  );

  const [selectedId, setSelectedId] = useState<string | undefined>(rows[0]?.connectorId);
  const selected = rows.find(r => r.connectorId === selectedId) ?? null;

  const [draft, setDraft] = useState<Draft | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const canWrite = !!elevatedSessionId;

  // ── Secret presence (names only) ──────────────────────────────────────────
  const [secretKeys, setSecretKeys] = useState<ReadonlyMap<string, boolean> | null>(null);
  const [storageLabel, setStorageLabel] = useState('the secret store');

  const refreshSecrets = useCallback(async (): Promise<void> => {
    if (!elevatedSessionId) return;
    const res = await getSecretStatus(elevatedSessionId);
    if (res.ok && res.data) {
      setSecretKeys(new Map(res.data.keys.map(k => [k.keyName, k.present])));
      if (res.data.storageLabel) setStorageLabel(res.data.storageLabel);
    }
  }, [elevatedSessionId]);

  useEffect(() => {
    void refreshSecrets();
  }, [refreshSecrets, catalog]);

  function secretStatusOf(ref: string): DashboardSecretFieldStatus {
    const keyName = secretStoreKeyNameOf(ref);
    if (keyName === null || secretKeys === null) return 'unknown';
    return secretKeys.get(keyName) === true ? 'present' : 'missing';
  }

  function fieldsOf(connectorType: string): readonly ConnectorConfigurationField[] | null {
    return connectorTypes.find(t => t.connectorType === connectorType)?.fields ?? null;
  }

  /** Remove the value stored under a `file:KEY` reference. The entry is not touched. */
  async function handleRemoveSecret(ref: string): Promise<void> {
    const keyName = secretStoreKeyNameOf(ref);
    if (!elevatedSessionId || keyName === null) return;
    setBusy(true);
    setFeedback(null);
    const res = await deleteSecret(elevatedSessionId, keyName);
    setBusy(false);
    if (!res.ok) {
      setFeedback({ type: 'error', msg: res.error ?? 'The stored value could not be removed' });
      return;
    }
    setFeedback({
      type: 'success',
      msg: `Stored value for ${keyName} removed. A connector that references it will need setup after the next restart.`,
    });
    await refreshSecrets();
  }

  // ── Form ──────────────────────────────────────────────────────────────────

  function openAdd(): void {
    setFeedback(null);
    setDraft(emptyDraft(connectorTypes));
  }

  function openEdit(row: ConnectorRow): void {
    setFeedback(null);
    setDraft({
      mode: 'edit',
      connectorId: row.connectorId,
      connectorType: row.connectorType,
      allowedSystems: row.allowedSystems.join(', '),
      dataClass: row.dataClass,
      values: formValuesFromConfiguration(fieldsOf(row.connectorType) ?? [], row.configuration),
      secretValues: {},
    });
  }

  function changeType(connectorType: string): void {
    setDraft(d =>
      d === null
        ? d
        : {
            ...d,
            connectorType,
            values: formValuesFromConfiguration(fieldsOf(connectorType) ?? [], {}),
            secretValues: {},
          }
    );
  }

  function setValue(key: string, value: string | boolean): void {
    setDraft(d => (d === null ? d : { ...d, values: { ...d.values, [key]: value } }));
  }

  function setSecretValue(key: string, value: string): void {
    setDraft(d => (d === null ? d : { ...d, secretValues: { ...d.secretValues, [key]: value } }));
  }

  /** Store each secret value typed this round. Returns the first failure, or null. */
  async function storeTypedSecrets(
    sessionId: string,
    current: Draft,
    fields: readonly ConnectorConfigurationField[]
  ): Promise<string | null> {
    for (const field of fields) {
      if (field.kind !== 'secret_ref') continue;
      const value = current.secretValues[field.key] ?? '';
      if (value.length === 0) continue;
      const ref = current.values[field.key];
      const keyName = typeof ref === 'string' ? secretStoreKeyNameOf(ref.trim()) : null;
      if (keyName === null) {
        return `${field.label}: a value can only be stored for a reference of the form file:KEY (UPPER_SNAKE_CASE).`;
      }
      const res = await storeSecret(sessionId, keyName, value);
      if (!res.ok) return `${field.label}: ${res.error ?? 'the secret could not be stored'}`;
    }
    return null;
  }

  async function handleSave(): Promise<void> {
    if (!elevatedSessionId || draft === null) return;
    const fields = fieldsOf(draft.connectorType);
    setBusy(true);
    setFeedback(null);

    const secretError = await storeTypedSecrets(elevatedSessionId, draft, fields ?? []);
    if (secretError !== null) {
      setBusy(false);
      setFeedback({ type: 'error', msg: secretError });
      return;
    }

    const allowedSystems = parseList(draft.allowedSystems);
    const res =
      draft.mode === 'add'
        ? await addConnector(elevatedSessionId, {
            connectorId: draft.connectorId.trim(),
            connectorType: draft.connectorType,
            allowedSystems,
            dataClass: draft.dataClass,
            enabled: true,
            configuration: configurationFromFormValues(fields ?? [], draft.values),
          })
        : await updateConnector(elevatedSessionId, draft.connectorId, {
            allowedSystems,
            dataClass: draft.dataClass,
            // A type the running platform has no factory for publishes no
            // fields; its saved configuration is left as it is.
            ...(fields !== null
              ? { configuration: configurationFromFormValues(fields, draft.values) }
              : {}),
          });
    setBusy(false);
    void refreshSecrets();

    if (!res.ok) {
      setFeedback({
        type: 'error',
        msg: res.error ?? 'The connector could not be saved',
        ...(res.details !== undefined ? { details: res.details } : {}),
      });
      return;
    }
    setFeedback({
      type: 'success',
      msg:
        draft.mode === 'add'
          ? `${draft.connectorId.trim()} saved. Restart Nexus to load it.`
          : `${draft.connectorId} saved. Restart Nexus to apply the change.`,
    });
    setSelectedId(draft.connectorId.trim());
    setDraft(null);
    onCatalogReload?.();
  }

  // ── Row actions ───────────────────────────────────────────────────────────

  async function handleSetEnabled(row: ConnectorRow, enabled: boolean): Promise<void> {
    if (!elevatedSessionId) return;
    setBusy(true);
    setFeedback(null);
    const res = await updateConnector(elevatedSessionId, row.connectorId, { enabled });
    setBusy(false);
    if (!res.ok) {
      setFeedback({
        type: 'error',
        msg: res.error ?? 'The connector could not be updated',
        ...(res.details !== undefined ? { details: res.details } : {}),
      });
      return;
    }
    setFeedback({
      type: 'success',
      msg: `${row.connectorId} ${enabled ? 'enabled' : 'disabled'}. Restart Nexus to apply the change.`,
    });
    onCatalogReload?.();
  }

  async function handleDelete(connectorId: string): Promise<void> {
    if (!elevatedSessionId) return;
    setBusy(true);
    setFeedback(null);
    setConfirmDeleteId(null);
    const res = await removeConnector(elevatedSessionId, connectorId);
    setBusy(false);
    if (!res.ok) {
      setFeedback({ type: 'error', msg: res.error ?? 'The connector could not be removed' });
      return;
    }
    setFeedback({
      type: 'success',
      msg: `${connectorId} removed. Restart Nexus to apply the change.`,
    });
    onCatalogReload?.();
  }

  async function handleProbe(connectorId: string): Promise<void> {
    if (!elevatedSessionId) return;
    setBusy(true);
    setFeedback(null);
    setDiagnostic(null);
    const res = await probeConnector(elevatedSessionId, connectorId);
    setBusy(false);
    if (res.data !== undefined) {
      setDiagnostic({ kind: 'probe', connectorId, result: res.data });
    } else {
      setFeedback({ type: 'error', msg: res.error ?? 'The probe could not be run' });
    }
  }

  async function handleTest(connectorId: string): Promise<void> {
    if (!elevatedSessionId) return;
    setBusy(true);
    setFeedback(null);
    setDiagnostic(null);
    const res = await testConnector(elevatedSessionId, connectorId);
    setBusy(false);
    // A failing test answers ok:false and still carries the result.
    if (res.data !== undefined) {
      setDiagnostic({ kind: 'test', connectorId, result: res.data });
    } else {
      setFeedback({ type: 'error', msg: res.error ?? 'The connection test could not be run' });
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  const draftFields = draft === null ? null : fieldsOf(draft.connectorType);
  const shownDiagnostic =
    diagnostic !== null && diagnostic.connectorId === selected?.connectorId ? diagnostic : null;

  return (
    <PanelChrome surface={surface}>
      {feedback && (
        <div className={`nx-admin-panel__feedback nx-admin-panel__feedback--${feedback.type}`}>
          <p>{feedback.msg}</p>
          {feedback.details !== undefined && feedback.details.length > 0 && (
            <ul>
              {feedback.details.map(issue => (
                <li key={`${issue.path}|${issue.message}`}>
                  {issue.path}: {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="nx-admin-panel__table">
        <AdminManifestTable<TableRow>
          rows={rows}
          idKey="connectorId"
          columns={COLUMNS}
          selectedId={selectedId}
          onSelect={setSelectedId}
          rowState={row => STATE_BADGE[row.runtime.kind]}
          rowStateLabel={row => STATE_LABEL[row.runtime.kind]}
        />
      </div>
      <div className="nx-admin-panel__form">
        <AdminManifestReadForm
          entry={
            selected
              ? {
                  connectorId: selected.connectorId,
                  connectorType: selected.connectorType,
                  allowedSystems: selected.allowedSystems,
                  dataClass: selected.dataClass,
                  enabled: selected.enabled,
                  configuration: selected.configuration,
                }
              : null
          }
          title={
            selected ? `Connector — ${selected.connectorId} (${selected.connectorType})` : undefined
          }
          secretFields={
            selected
              ? surface.secretFields.filter(f => f.fieldPath.startsWith(`${selected.connectorId}.`))
              : []
          }
        />
        {selected ? (
          <div className="nx-admin-panel__capabilities">
            <h4>State</h4>
            <p>{runtimeSentence(selected.runtime)}</p>
            {selected.runtime.kind === 'needs_setup' && selected.runtime.issues !== undefined && (
              <ul>
                {selected.runtime.issues.map(issue => (
                  <li key={`${issue.path}|${issue.message}`}>
                    {issue.path}: {issue.message}
                  </li>
                ))}
              </ul>
            )}
            <h4>Reported capabilities</h4>
            {selected.capabilities.length > 0 ? (
              <ul className="nx-admin-panel__capabilities-list">
                {selected.capabilities.map(cap => (
                  <li key={cap}>
                    <code>{cap}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="nx-admin-panel__capabilities-empty">
                None. Capabilities are reported by a built connector; this one is not built in the
                running platform.
              </p>
            )}
            {shownDiagnostic?.kind === 'probe' && (
              <>
                <h4>Probe: {shownDiagnostic.result.healthy ? 'healthy' : 'unhealthy'}</h4>
                <pre>{JSON.stringify(shownDiagnostic.result.detail, null, 2)}</pre>
              </>
            )}
            {shownDiagnostic?.kind === 'test' && (
              <>
                <h4>Connection test: {shownDiagnostic.result.ok ? 'passed' : 'failed'}</h4>
                {shownDiagnostic.result.error !== undefined && (
                  <p>{shownDiagnostic.result.error}</p>
                )}
                <pre>{JSON.stringify(shownDiagnostic.result.detail, null, 2)}</pre>
              </>
            )}
          </div>
        ) : null}
      </div>
      <div className="nx-admin-panel__actions">
        {canWrite ? (
          <>
            <button type="button" disabled={busy} onClick={openAdd}>
              + Add connector
            </button>
            {selected && selected.saved && (
              <>
                <button type="button" disabled={busy} onClick={() => openEdit(selected)}>
                  Edit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSetEnabled(selected, !selected.enabled)}
                >
                  {selected.enabled ? 'Disable' : 'Enable'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleProbe(selected.connectorId)}
                >
                  Probe
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTest(selected.connectorId)}
                >
                  Test connection
                </button>
                {confirmDeleteId === selected.connectorId ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(selected.connectorId)}
                    >
                      Confirm delete
                    </button>
                    <button type="button" onClick={() => setConfirmDeleteId(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDeleteId(selected.connectorId)}
                  >
                    Delete
                  </button>
                )}
              </>
            )}
          </>
        ) : (
          <button type="button" disabled title="Elevated session required">
            + Add connector
          </button>
        )}
      </div>
      {draft !== null && canWrite && (
        <div className="nx-admin-panel__add-form">
          <h4>{draft.mode === 'add' ? 'Add connector' : `Edit ${draft.connectorId}`}</h4>
          <div>
            <label htmlFor="nx-connector-id">Connector ID *</label>{' '}
            <input
              id="nx-connector-id"
              value={draft.connectorId}
              disabled={draft.mode === 'edit'}
              onChange={e => setDraft({ ...draft, connectorId: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="nx-connector-type">Connector type *</label>{' '}
            <select
              id="nx-connector-type"
              value={draft.connectorType}
              disabled={draft.mode === 'edit'}
              onChange={e => changeType(e.target.value)}
            >
              {draft.mode === 'edit' && draftFields === null && (
                <option value={draft.connectorType}>{draft.connectorType}</option>
              )}
              {connectorTypes.map(t => (
                <option key={t.connectorType} value={t.connectorType}>
                  {t.connectorType}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="nx-connector-systems">Allowed systems *</label>{' '}
            <input
              id="nx-connector-systems"
              value={draft.allowedSystems}
              aria-describedby="nx-connector-systems-help"
              onChange={e => setDraft({ ...draft, allowedSystems: e.target.value })}
            />
            <small id="nx-connector-systems-help">
              {' '}
              Comma-separated target-system names this connector serves. No wildcard.
            </small>
          </div>
          <div>
            <label htmlFor="nx-connector-data-class">Data class *</label>{' '}
            <select
              id="nx-connector-data-class"
              value={draft.dataClass}
              onChange={e => setDraft({ ...draft, dataClass: e.target.value })}
            >
              <option value="">— choose —</option>
              {DATA_CLASS_ORDER.map(dataClass => (
                <option key={dataClass} value={dataClass}>
                  {dataClass}
                </option>
              ))}
            </select>
          </div>
          {draftFields === null && (
            <p>
              No connector of type “{draft.connectorType}” is registered in the running platform, so
              its configuration cannot be edited here. It is left as saved.
            </p>
          )}
          {(draftFields ?? []).map(field => (
            <ConfigurationFieldInput
              key={field.key}
              field={field}
              value={draft.values[field.key] ?? ''}
              secretValue={draft.secretValues[field.key] ?? ''}
              secretStatus={
                field.kind === 'secret_ref'
                  ? secretStatusOf(String(draft.values[field.key] ?? '').trim())
                  : 'unknown'
              }
              storageLabel={storageLabel}
              busy={busy}
              onChange={value => setValue(field.key, value)}
              onSecretChange={value => setSecretValue(field.key, value)}
              onRemoveSecret={ref => void handleRemoveSecret(ref)}
            />
          ))}
          <div>
            <button type="button" disabled={busy} onClick={() => void handleSave()}>
              {busy ? 'Saving…' : 'Save connector'}
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </PanelChrome>
  );
}

// ── One generated input per configuration field ─────────────────────────────

interface FieldInputProps {
  field: ConnectorConfigurationField;
  value: string | boolean;
  secretValue: string;
  secretStatus: DashboardSecretFieldStatus;
  storageLabel: string;
  busy: boolean;
  onChange: (value: string | boolean) => void;
  onSecretChange: (value: string) => void;
  onRemoveSecret: (ref: string) => void;
}

function ConfigurationFieldInput({
  field,
  value,
  secretValue,
  secretStatus,
  storageLabel,
  busy,
  onChange,
  onSecretChange,
  onRemoveSecret,
}: FieldInputProps) {
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const id = `nx-connector-field-${field.key}`;
  const helpId = `${id}-help`;
  const mark = field.required ? ' *' : '';
  const help =
    field.help !== undefined ? <small id={helpId}> {field.help}</small> : <small id={helpId} />;

  if (field.kind === 'boolean') {
    return (
      <div>
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          aria-describedby={helpId}
          onChange={e => onChange(e.target.checked)}
        />{' '}
        <label htmlFor={id}>
          {field.label}
          {mark}
        </label>
        {help}
      </div>
    );
  }

  const text = typeof value === 'string' ? value : '';

  if (field.kind === 'enum') {
    return (
      <div>
        <label htmlFor={id}>
          {field.label}
          {mark}
        </label>{' '}
        <select
          id={id}
          value={text}
          aria-describedby={helpId}
          onChange={e => onChange(e.target.value)}
        >
          {!field.required && <option value="">(default)</option>}
          {(field.options ?? []).map(option => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        {help}
      </div>
    );
  }

  if (field.kind === 'secret_ref') {
    const valueId = `${id}-value`;
    return (
      <div>
        <label htmlFor={id}>
          {field.label} — secret reference{mark}
        </label>{' '}
        <input
          id={id}
          value={text}
          placeholder="file:KEY_NAME"
          aria-describedby={helpId}
          onChange={e => onChange(e.target.value)}
        />
        <AdminSecretField fieldPath={field.key} status={secretStatus} />
        {secretStatus === 'present' &&
          (confirmingRemove ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmingRemove(false);
                  onRemoveSecret(text.trim());
                }}
              >
                Confirm remove
              </button>
              <button type="button" onClick={() => setConfirmingRemove(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => setConfirmingRemove(true)}>
              Remove stored value
            </button>
          ))}
        <label htmlFor={valueId}>{field.label} — new value</label>{' '}
        <input
          id={valueId}
          type="password"
          autoComplete="new-password"
          value={secretValue}
          onChange={e => onSecretChange(e.target.value)}
        />
        <small id={helpId}>
          {' '}
          The reference names a secret; the value is stored encrypted in {storageLabel} when you
          save and is never shown again. Leave the value empty to keep the current one.
        </small>
      </div>
    );
  }

  return (
    <div>
      <label htmlFor={id}>
        {field.label}
        {mark}
      </label>{' '}
      <input
        id={id}
        value={text}
        inputMode={field.kind === 'integer' ? 'numeric' : 'text'}
        aria-describedby={helpId}
        onChange={e => onChange(e.target.value)}
      />
      {field.kind === 'string_list' && <small> Comma-separated.</small>}
      {help}
    </div>
  );
}
