// packages/workspace-ref/src/client/components/admin/panels/people-access-panel.tsx
//
// AMEND-nexus-admin-people-access-v0-1-0 §5 — People & Access.
//
// The page where an admin gives a person access and takes it away:
//   - a person is a principal (the RBAC envelope) plus a HUMAN actor bound
//     to that principal; both are written from one form (Laws A, C);
//   - roles come from the server's role catalog (Law D);
//   - a sign-in key is issued once, shown once, and can be revoked (Law F).
//
// What is listed comes from the admin catalog; the join and the payloads
// are in people-access-model.ts. The page validates nothing itself: the
// server's refusal is printed as sent, with every reason.

import { useMemo, useState } from 'react';
import {
  AdminManifestTable,
  type ManifestTableColumn,
} from '../primitives/admin-manifest-table.js';
import type { DashboardReadinessState } from '@nexus/contracts';
import type { AdminCatalog, AdminCatalogRole } from '../../../admin-catalog-api.js';
import {
  addActor,
  addPrincipal,
  deleteActor,
  issueActorCredential,
  removePrincipal,
  revokeActorCredential,
  setActorRoles,
  updateActor,
  updatePrincipal,
  type WriterIssue,
  type WriterResponse,
} from '../../../admin-writer-api.js';
import {
  adminKeyNote,
  actorCreatePayload,
  actorUpdatePayload,
  emptyPersonForm,
  formFromPerson,
  joinPeople,
  principalCreatePayload,
  principalUpdatePayload,
  systemOptionsFromConnectors,
  type PersonForm,
  type PersonRow,
  type PersonState,
} from './people-access-model.js';

interface Props {
  elevatedSessionId?: string | undefined;
  /** The admin using the page; their actor's environment is the default for a new person. */
  adminPrincipalId?: string | undefined;
  catalog?: AdminCatalog | undefined;
  onCatalogReload: () => void;
}

interface Feedback {
  readonly type: 'success' | 'error';
  readonly msg: string;
  readonly details?: readonly WriterIssue[];
}

type FormTarget =
  | { readonly kind: 'add' }
  | { readonly kind: 'give_access'; readonly row: PersonRow }
  | { readonly kind: 'edit'; readonly row: PersonRow };

type TableRow = {
  key: string;
  name: string;
  email: string;
  roles: string;
  signIn: string;
  state: PersonState;
  enabled: boolean;
};

const DEFAULT_ENVIRONMENT = 'reference';

const STATE_BADGE: Record<PersonState, DashboardReadinessState> = {
  complete: 'configured',
  no_actor: 'missing',
  shared_principal: 'partial',
  no_principal: 'blocked',
};
const STATE_LABEL: Record<PersonState, string> = {
  complete: 'active',
  no_actor: 'no access',
  shared_principal: 'shares a principal',
  no_principal: 'no principal',
};

const COLUMNS: readonly ManifestTableColumn<TableRow>[] = [
  { key: 'name', label: 'name' },
  { key: 'email', label: 'email' },
  { key: 'roles', label: 'roles' },
  { key: 'signIn', label: 'sign-in' },
];

function signInSummary(row: PersonRow): string {
  if (row.actor === null) return '—';
  const issued = row.credentials.filter(c => c.source === 'issued').length;
  const fromFile = row.credentials.some(c => c.source === 'file');
  const parts = [
    ...(issued > 0 ? [`${issued} key${issued === 1 ? '' : 's'}`] : []),
    ...(fromFile ? ['key file'] : []),
  ];
  return parts.length > 0 ? parts.join(' + ') : 'none';
}

function failure<T>(res: WriterResponse<T>, fallback: string, prefix = ''): Feedback {
  return {
    type: 'error',
    msg: prefix + (res.error ?? fallback),
    ...(res.details !== undefined ? { details: res.details } : {}),
  };
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

export function PeopleAccessPanel({
  elevatedSessionId,
  adminPrincipalId,
  catalog,
  onCatalogReload,
}: Props) {
  const canWrite = !!elevatedSessionId;
  const people = useMemo(
    () =>
      joinPeople(catalog?.principals ?? [], catalog?.allActors ?? [], catalog?.credentials ?? []),
    [catalog]
  );
  const tableRows: TableRow[] = useMemo(
    () =>
      people.map(row => ({
        key: row.key,
        name: row.displayName,
        email: row.email || '—',
        roles: row.roles.length > 0 ? row.roles.join(', ') : '—',
        signIn: signInSummary(row),
        state: row.state,
        enabled: row.enabled,
      })),
    [people]
  );

  const [selectedKey, setSelectedKey] = useState<string | undefined>(undefined);
  const selected = people.find(row => row.key === selectedKey) ?? null;
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [formTarget, setFormTarget] = useState<FormTarget | null>(null);
  const [draft, setDraft] = useState<PersonForm | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  /** A key just issued. Held only until the admin says it is stored. */
  const [issuedKey, setIssuedKey] = useState<{ person: string; apiKey: string } | null>(null);

  // ── Option lists, all from the catalog ──────────────────────────────────
  const octLevels = useMemo(() => (catalog?.octLevels ?? []).map(o => o.id), [catalog]);
  const riskTiers = useMemo(
    () => [...(catalog?.riskTiers ?? [])].sort((a, b) => a.order - b.order).map(t => t.id),
    [catalog]
  );
  const runTypes = catalog?.runTypes ?? [];
  const transitClasses = catalog?.transitClasses ?? [];
  const roleCatalog: readonly AdminCatalogRole[] = catalog?.roleCatalog ?? [];
  const connectorSystems = useMemo(
    () => systemOptionsFromConnectors(catalog?.allConnectors ?? []),
    [catalog]
  );
  const adminEnvironment =
    (catalog?.allActors ?? []).find(a => a.principalId === adminPrincipalId)?.environment ??
    DEFAULT_ENVIRONMENT;

  function select(key: string): void {
    setSelectedKey(key);
    setFormTarget(null);
    setDraft(null);
    setConfirming(null);
    setFeedback(null);
  }

  function openForm(target: FormTarget): void {
    setFeedback(null);
    setConfirming(null);
    setFormTarget(target);
    setDraft(
      target.kind === 'add'
        ? emptyPersonForm({
            environment: adminEnvironment,
            octLevels,
            riskTiers,
            runTypes,
            transitClasses,
          })
        : {
            ...formFromPerson(target.row, adminEnvironment),
            ...(target.kind === 'give_access' ? { roles: ['workspace-user'] } : {}),
          }
    );
  }

  function closeForm(): void {
    setFormTarget(null);
    setDraft(null);
  }

  /** Run one write; on refusal print it and report false. */
  async function attempt<T>(
    call: () => Promise<WriterResponse<T>>,
    fallback: string,
    prefix = ''
  ): Promise<WriterResponse<T> | null> {
    const res = await call();
    if (res.ok) return res;
    setFeedback(failure(res, fallback, prefix));
    return null;
  }

  async function savePerson(): Promise<void> {
    if (!elevatedSessionId || !formTarget || !draft) return;
    const session = elevatedSessionId;
    setBusy(true);
    setFeedback(null);
    try {
      if (formTarget.kind === 'edit') {
        const { principal, actor } = formTarget.row;
        if (!principal || !actor) return;
        if (
          !(await attempt(
            () => updatePrincipal(session, principal.principalId, principalUpdatePayload(draft)),
            "Failed to save the person's access"
          ))
        ) {
          return;
        }
        if (
          !(await attempt(
            () => updateActor(session, actor.actorId, actorUpdatePayload(draft)),
            'Failed to save the sign-in actor',
            "The person's access was saved, but their sign-in actor was not: "
          ))
        ) {
          onCatalogReload();
          return;
        }
        let keyNote: string | null = null;
        if (!sameMembers(draft.roles, formTarget.row.roles)) {
          const rolesSaved = await attempt(
            () => setActorRoles(session, actor.actorId, draft.roles),
            'Failed to save roles',
            'Access was saved; roles were not: '
          );
          if (!rolesSaved) {
            onCatalogReload();
            return;
          }
          keyNote = adminKeyNote(rolesSaved.data?.adminSigningKey);
        }
        setFeedback({
          type: 'success',
          msg: `Saved ${draft.displayName.trim()}.${keyNote ? ' ' + keyNote : ''}`,
        });
      } else {
        const principalId =
          formTarget.kind === 'give_access' && formTarget.row.principal
            ? formTarget.row.principal.principalId
            : crypto.randomUUID();
        const actorId = crypto.randomUUID();
        const principalSaved =
          formTarget.kind === 'give_access'
            ? await attempt(
                () => updatePrincipal(session, principalId, principalUpdatePayload(draft)),
                "Failed to save the person's record"
              )
            : await attempt(
                () => addPrincipal(session, principalCreatePayload(draft, principalId)),
                "Failed to save the person's record"
              );
        if (!principalSaved) return;
        if (
          !(await attempt(
            () => addActor(session, actorCreatePayload(draft, actorId, principalId)),
            'Failed to save the sign-in actor',
            "The person's record was saved, but their sign-in actor was not. " +
              'Select them and choose Give access to finish. Reason: '
          ))
        ) {
          onCatalogReload();
          return;
        }
        let keyNote: string | null = null;
        if (draft.roles.length > 0) {
          const rolesSaved = await attempt(
            () => setActorRoles(session, actorId, draft.roles),
            'Failed to save roles',
            'The person was saved without roles: '
          );
          if (!rolesSaved) {
            onCatalogReload();
            return;
          }
          keyNote = adminKeyNote(rolesSaved.data?.adminSigningKey);
        }
        setSelectedKey(principalId);
        setFeedback({
          type: 'success',
          msg:
            `Saved ${draft.displayName.trim()}. Issue a sign-in key so they can sign in.` +
            (keyNote ? ' ' + keyNote : ''),
        });
      }
      closeForm();
      onCatalogReload();
    } finally {
      setBusy(false);
    }
  }

  async function act(
    call: () => Promise<WriterResponse<unknown>>,
    fallback: string,
    success: string
  ): Promise<void> {
    setBusy(true);
    setFeedback(null);
    setConfirming(null);
    try {
      if (await attempt(call, fallback)) {
        setFeedback({ type: 'success', msg: success });
        onCatalogReload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function issueKey(row: PersonRow): Promise<void> {
    if (!elevatedSessionId || !row.actor) return;
    const session = elevatedSessionId;
    const actorId = row.actor.actorId;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await attempt(
        () => issueActorCredential(session, actorId),
        'Failed to issue a sign-in key'
      );
      if (res?.data) setIssuedKey({ person: row.displayName, apiKey: res.data.apiKey });
    } finally {
      setBusy(false);
    }
  }

  const session = elevatedSessionId ?? '';

  return (
    <section className="nx-admin-panel" data-testid="people-access-panel">
      <header className="nx-admin-panel__header">
        <h2 className="nx-admin-panel__title">People &amp; Access</h2>
      </header>
      <p className="nx-admin-endpoint-form__hint">
        Each person has their own access record and signs in as themselves. Agents are set up below.
      </p>

      {feedback && (
        <div
          className={`nx-admin-panel__feedback nx-admin-panel__feedback--${feedback.type}`}
          role="status"
        >
          <span>{feedback.msg}</span>
          {feedback.details !== undefined && feedback.details.length > 0 && (
            <ul>
              {feedback.details.map(issue => (
                <li key={`${issue.path}:${issue.message}`}>
                  {issue.path}: {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {issuedKey && (
        <div className="nx-admin-panel__feedback nx-admin-panel__feedback--info" role="alert">
          <p>
            Sign-in key for {issuedKey.person}. Give it to them now. It will not be shown again:
            Nexus keeps only a fingerprint of it.
          </p>
          <code data-testid="issued-key">{issuedKey.apiKey}</code>
          <div className="nx-admin-endpoint-form__actions">
            <button
              type="button"
              className="nx-admin-btn nx-admin-btn--secondary"
              onClick={() => void navigator.clipboard?.writeText(issuedKey.apiKey)}
            >
              Copy
            </button>
            <button
              type="button"
              className="nx-admin-btn nx-admin-btn--primary"
              onClick={() => {
                setIssuedKey(null);
                onCatalogReload();
              }}
            >
              I have stored it
            </button>
          </div>
        </div>
      )}

      <div className="nx-admin-panel__table">
        <AdminManifestTable
          rows={tableRows}
          idKey="key"
          columns={COLUMNS}
          selectedId={selectedKey}
          onSelect={select}
          rowState={row =>
            row.enabled || row.state !== 'complete' ? STATE_BADGE[row.state] : 'disabled'
          }
          rowStateLabel={row =>
            row.state === 'complete' && !row.enabled ? 'disabled' : STATE_LABEL[row.state]
          }
        />
      </div>

      {canWrite && formTarget === null && (
        <div className="nx-admin-panel__actions">
          <button
            type="button"
            className="nx-admin-btn nx-admin-btn--primary"
            disabled={busy}
            onClick={() => openForm({ kind: 'add' })}
          >
            Add person
          </button>
        </div>
      )}
      {!canWrite && (
        <p className="nx-admin-endpoint-form__hint">Re-authenticate to change people or access.</p>
      )}

      {selected && formTarget === null && (
        <PersonDetail
          row={selected}
          canWrite={canWrite}
          busy={busy}
          credentialIssuing={catalog?.credentialIssuing === true}
          confirming={confirming}
          setConfirming={setConfirming}
          onEdit={() => openForm({ kind: 'edit', row: selected })}
          onGiveAccess={() => openForm({ kind: 'give_access', row: selected })}
          onToggleEnabled={actor =>
            void act(
              () => updateActor(session, actor.actorId, { enabled: actor.enabled === false }),
              'Failed to change the person',
              actor.enabled === false
                ? `${selected.displayName} can sign in again.`
                : `${selected.displayName} is disabled: signed out and unable to sign in.`
            )
          }
          onRemoveAccess={actor =>
            void act(
              () => deleteActor(session, actor.actorId),
              'Failed to remove access',
              selected.state === 'complete'
                ? `${selected.displayName} no longer has access. Their record is kept.`
                : `The sign-in actor ${selected.displayName} is removed.`
            )
          }
          onRemoveRecord={principalId =>
            void act(
              () => removePrincipal(session, principalId),
              'Failed to remove the record',
              `The record of ${selected.displayName} is removed.`
            )
          }
          onIssueKey={() => void issueKey(selected)}
          onRevokeKey={(actor, credentialId) =>
            void act(
              () => revokeActorCredential(session, actor.actorId, credentialId),
              'Failed to revoke the key',
              'The key is revoked and no longer signs in.'
            )
          }
        />
      )}

      {formTarget !== null && draft !== null && (
        <PersonFormView
          title={
            formTarget.kind === 'add'
              ? 'Add person'
              : formTarget.kind === 'edit'
                ? `Edit access: ${formTarget.row.displayName}`
                : `Give access: ${formTarget.row.displayName}`
          }
          draft={draft}
          setDraft={setDraft}
          busy={busy}
          octLevels={octLevels}
          riskTiers={riskTiers}
          systems={[...new Set([...connectorSystems, ...draft.systems])]}
          capabilities={[...new Set([...(catalog?.capabilityIds ?? []), ...draft.capabilities])]}
          runTypes={runTypes}
          transitClasses={transitClasses}
          roleCatalog={roleCatalog}
          onSave={() => void savePerson()}
          onCancel={closeForm}
        />
      )}
    </section>
  );
}

// ── Detail ────────────────────────────────────────────────────────────────

interface DetailProps {
  row: PersonRow;
  canWrite: boolean;
  busy: boolean;
  credentialIssuing: boolean;
  confirming: string | null;
  setConfirming: (value: string | null) => void;
  onEdit: () => void;
  onGiveAccess: () => void;
  onToggleEnabled: (actor: NonNullable<PersonRow['actor']>) => void;
  onRemoveAccess: (actor: NonNullable<PersonRow['actor']>) => void;
  onRemoveRecord: (principalId: string) => void;
  onIssueKey: () => void;
  onRevokeKey: (actor: NonNullable<PersonRow['actor']>, credentialId: string) => void;
}

const STATE_EXPLANATION: Record<Exclude<PersonState, 'complete'>, string> = {
  no_actor:
    'This person has a record and no access: nobody can sign in as them. Give access, or remove the record if it was never used.',
  shared_principal:
    'This sign-in actor shares the access record of another person. Remove it and add the person on their own.',
  no_principal: 'This sign-in actor points at an access record that does not exist. Remove it.',
};

function PersonDetail({
  row,
  canWrite,
  busy,
  credentialIssuing,
  confirming,
  setConfirming,
  onEdit,
  onGiveAccess,
  onToggleEnabled,
  onRemoveAccess,
  onRemoveRecord,
  onIssueKey,
  onRevokeKey,
}: DetailProps) {
  const { principal, actor } = row;
  const transit = principal?.firewallTransitRights;
  const list = (values: readonly string[] | undefined): string =>
    values && values.length > 0 ? values.join(', ') : 'none';
  const facts: ReadonlyArray<readonly [string, string]> = [
    ['Email', row.email || '—'],
    ['OCT level', principal?.octLevel ?? actor?.octLevel ?? '—'],
    ['Risk tier', principal?.maxDelegableRiskTier ?? actor?.riskCeiling ?? '—'],
    ['Systems', list(principal?.allowedSystems ?? actor?.allowedSystems)],
    ['Capabilities', list(principal?.permittedCapabilities ?? actor?.allowedCapabilities)],
    ['Run types', list(principal?.permittedRunTypes)],
    ['Data may go out as', list(transit?.outbound)],
    ['Data may come back as', list(transit?.inbound)],
    ['Roles', list(row.roles)],
  ];

  return (
    <div className="nx-admin-panel__form" data-testid="person-detail">
      <h3>{row.displayName}</h3>
      {row.state !== 'complete' && (
        <p className="nx-admin-panel__feedback nx-admin-panel__feedback--error">
          {STATE_EXPLANATION[row.state]}
        </p>
      )}
      {row.differences.length > 0 && (
        <p className="nx-admin-panel__feedback nx-admin-panel__feedback--error">
          The sign-in actor differs from this person&apos;s access: {row.differences.join(', ')}.
          Edit access and save to bring them back together.
        </p>
      )}
      <dl className="nx-admin-endpoint-form__readonly">
        {facts.map(([label, value]) => (
          <div key={label} className="nx-admin-endpoint-form__row">
            <dt className="nx-admin-endpoint-form__label">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      {actor && (
        <div>
          <h4>Sign-in</h4>
          {row.credentials.length === 0 && <p>No sign-in key. This person cannot sign in yet.</p>}
          <ul>
            {row.credentials.map(credential =>
              credential.source === 'file' || credential.credentialId === null ? (
                <li key="file">
                  A key read from a key file at start-up. It stops working when the file is removed;
                  it cannot be revoked here.
                </li>
              ) : (
                <li key={credential.credentialId}>
                  Key issued {credential.issuedAt ?? ''}{' '}
                  {canWrite &&
                    (confirming === `revoke:${credential.credentialId}` ? (
                      <button
                        type="button"
                        className="nx-admin-btn nx-admin-btn--danger"
                        disabled={busy}
                        onClick={() => onRevokeKey(actor, credential.credentialId as string)}
                      >
                        Confirm revoke
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="nx-admin-btn nx-admin-btn--secondary"
                        disabled={busy}
                        onClick={() => setConfirming(`revoke:${credential.credentialId}`)}
                      >
                        Revoke
                      </button>
                    ))}
                </li>
              )
            )}
          </ul>
          {!credentialIssuing && (
            <p className="nx-admin-endpoint-form__hint">
              Sign-in credentials are issued by your identity provider, not by Nexus.
            </p>
          )}
        </div>
      )}

      {canWrite && (
        <div className="nx-admin-panel__actions">
          {row.state === 'no_actor' && principal && (
            <>
              <button
                type="button"
                className="nx-admin-btn nx-admin-btn--primary"
                disabled={busy}
                onClick={onGiveAccess}
              >
                Give access
              </button>
              {confirming === 'remove-record' ? (
                <button
                  type="button"
                  className="nx-admin-btn nx-admin-btn--danger"
                  disabled={busy}
                  onClick={() => onRemoveRecord(principal.principalId)}
                >
                  Confirm remove record
                </button>
              ) : (
                <button
                  type="button"
                  className="nx-admin-btn nx-admin-btn--danger"
                  disabled={busy}
                  onClick={() => setConfirming('remove-record')}
                >
                  Remove record
                </button>
              )}
            </>
          )}
          {row.state === 'complete' && actor && (
            <>
              <button
                type="button"
                className="nx-admin-btn nx-admin-btn--secondary"
                disabled={busy}
                onClick={onEdit}
              >
                Edit access
              </button>
              {credentialIssuing && actor.enabled !== false && (
                <button
                  type="button"
                  className="nx-admin-btn nx-admin-btn--secondary"
                  disabled={busy}
                  onClick={onIssueKey}
                >
                  Issue sign-in key
                </button>
              )}
              <button
                type="button"
                className="nx-admin-btn nx-admin-btn--secondary"
                disabled={busy}
                onClick={() => onToggleEnabled(actor)}
              >
                {actor.enabled !== false ? 'Disable' : 'Enable'}
              </button>
            </>
          )}
          {actor &&
            (confirming === 'remove' ? (
              <button
                type="button"
                className="nx-admin-btn nx-admin-btn--danger"
                disabled={busy}
                onClick={() => onRemoveAccess(actor)}
              >
                Confirm remove access
              </button>
            ) : (
              <button
                type="button"
                className="nx-admin-btn nx-admin-btn--danger"
                disabled={busy}
                onClick={() => setConfirming('remove')}
              >
                Remove access
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

// ── Form ──────────────────────────────────────────────────────────────────

interface FormProps {
  title: string;
  draft: PersonForm;
  setDraft: (next: PersonForm) => void;
  busy: boolean;
  octLevels: readonly string[];
  riskTiers: readonly string[];
  systems: readonly string[];
  capabilities: readonly string[];
  runTypes: readonly string[];
  transitClasses: readonly string[];
  roleCatalog: readonly AdminCatalogRole[];
  onSave: () => void;
  onCancel: () => void;
}

type ListField =
  | 'systems'
  | 'capabilities'
  | 'runTypes'
  | 'transitOutbound'
  | 'transitInbound'
  | 'roles';

function PersonFormView({
  title,
  draft,
  setDraft,
  busy,
  octLevels,
  riskTiers,
  systems,
  capabilities,
  runTypes,
  transitClasses,
  roleCatalog,
  onSave,
  onCancel,
}: FormProps) {
  const toggle = (field: ListField, value: string): void => {
    const current = draft[field];
    setDraft({
      ...draft,
      [field]: current.includes(value) ? current.filter(v => v !== value) : [...current, value],
    });
  };

  const textField = (label: string, field: 'displayName' | 'email' | 'environment') => (
    <label className="nx-admin-endpoint-form__field">
      <span className="nx-admin-endpoint-form__label">{label}</span>
      <input
        className="nx-admin-endpoint-form__input"
        type="text"
        value={draft[field]}
        onChange={e => setDraft({ ...draft, [field]: e.target.value })}
      />
    </label>
  );

  const selectField = (
    label: string,
    field: 'octLevel' | 'riskTier',
    options: readonly string[]
  ) => (
    <label className="nx-admin-endpoint-form__field">
      <span className="nx-admin-endpoint-form__label">{label}</span>
      <select
        className="nx-admin-endpoint-form__input"
        value={draft[field]}
        onChange={e => setDraft({ ...draft, [field]: e.target.value })}
      >
        {[...new Set([...options, draft[field]])].filter(Boolean).map(option => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );

  const checkboxes = (
    legend: string,
    field: ListField,
    options: ReadonlyArray<{ value: string; label: string; hint?: string }>,
    emptyText: string
  ) => (
    <fieldset className="nx-admin-endpoint-form__multifield">
      <legend className="nx-admin-endpoint-form__legend">
        {legend} ({draft[field].length} selected)
      </legend>
      {options.length === 0 && <p className="nx-admin-endpoint-form__hint">{emptyText}</p>}
      <div className="nx-admin-endpoint-form__chips">
        {options.map(option => (
          <label key={option.value} className="nx-admin-endpoint-form__chip">
            <input
              type="checkbox"
              checked={draft[field].includes(option.value)}
              onChange={() => toggle(field, option.value)}
            />
            <span title={option.hint}>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
  const plain = (values: readonly string[]) => values.map(value => ({ value, label: value }));

  return (
    <div className="nx-admin-panel__add-form" data-testid="person-form">
      <h3>{title}</h3>
      <div className="nx-admin-endpoint-form">
        <div className="nx-admin-endpoint-form__row">
          {textField('Name', 'displayName')}
          {textField('Email', 'email')}
        </div>
        <div className="nx-admin-endpoint-form__row">
          {selectField('OCT level', 'octLevel', octLevels)}
          {selectField('Risk tier', 'riskTier', riskTiers)}
          {textField('Environment', 'environment')}
        </div>
        {checkboxes(
          'Systems',
          'systems',
          plain(systems),
          'No connector serves a system yet. Add one under Connectors.'
        )}
        {checkboxes('Capabilities', 'capabilities', plain(capabilities), 'No capabilities listed.')}
        {checkboxes('Run types', 'runTypes', plain(runTypes), 'No run types listed.')}
        {checkboxes(
          'Data may go out as',
          'transitOutbound',
          plain(transitClasses),
          'No data classes listed.'
        )}
        {checkboxes(
          'Data may come back as',
          'transitInbound',
          plain(transitClasses),
          'No data classes listed.'
        )}
        {checkboxes(
          'Roles',
          'roles',
          roleCatalog.map(entry => ({ value: entry.role, label: entry.label, hint: entry.grants })),
          'No roles listed.'
        )}
        <div className="nx-admin-endpoint-form__actions">
          <button
            type="button"
            className="nx-admin-btn nx-admin-btn--primary"
            disabled={busy}
            onClick={onSave}
          >
            Save person
          </button>
          <button
            type="button"
            className="nx-admin-btn nx-admin-btn--secondary"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
