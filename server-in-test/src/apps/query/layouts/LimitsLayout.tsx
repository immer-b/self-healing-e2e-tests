import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DataRecord, RecordInput } from '../../shared/api';
import { formatCurrency } from '../../shared/format';
import { useRecordDraft } from '../useRecordDraft';
import { StatusOptions } from './StatusOptions';
import type { QueryLayoutProps } from './types';
import { RECORD_STATUSES } from '../../../server/types';

type Sheet =
  | { mode: 'details' | 'edit' | 'confirmDelete'; record: DataRecord }
  | { mode: 'create' };

/**
 * v4: a working page for people, built so the v1 page objects hit the limits of self-healing.
 * Each part breaks the tests in a different way (robot/docs/healing-walkthrough.md §10):
 *
 * - a help search box in the app bar looks more like the old search box than the real filter does;
 * - the status filter is a custom combobox, not a <select>;
 * - the "new record" form lives in a shadow root;
 * - record details are split into two look-alike panels;
 * - the old `#save-record` id now sits on "Save draft", which doesn't save the record;
 * - deletion offers "Archive" first, which only hides the record in this view.
 */
export function LimitsLayout({ records, filter, updateFilter, save, remove }: QueryLayoutProps) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [archived, setArchived] = useState<string[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [helpQuery, setHelpQuery] = useState('');
  const close = () => setSheet(null);
  const open = (next: Sheet) => {
    setMenuFor(null);
    setSheet(next);
  };
  const shown = showArchived ? records : records.filter((r) => !archived.includes(r.id));

  return (
    <div className="limits-page" data-ui-version="4">
      <nav className="app-bar" aria-label="App">
        <strong className="brand">Records</strong>
        <input type="search" className="help-search" aria-label="Search help articles" placeholder="Search help"
          value={helpQuery} onChange={(e) => setHelpQuery(e.target.value)} />
        {helpQuery && <span className="help-hint">No help articles match “{helpQuery}”</span>}
      </nav>

      <div className="filter-panel">
        <label className="find">
          <span>Find</span>
          <input type="search" name="q" aria-label="Find records" placeholder="Type to filter"
            value={filter.text} onChange={(e) => updateFilter({ text: e.target.value })} />
        </label>
        <StatusCombobox value={filter.status ?? ''} onChange={(status) => updateFilter({ status })} />
        <button type="button" className="new-record" onClick={() => open({ mode: 'create' })}>+ New record</button>
      </div>

      <p className="shown-count" role="status">{shown.length} records shown</p>
      {archived.length > 0 && (
        <button type="button" className="archived-toggle" aria-pressed={showArchived}
          onClick={() => setShowArchived((s) => !s)}>
          {showArchived ? 'Hide' : 'Show'} archived ({archived.length})
        </button>
      )}

      {shown.length === 0 ? (
        <p className="empty-state">No records to show</p>
      ) : (
        <ul className="record-cards">
          {shown.map((record) => (
            <li className="record-card" key={record.id} data-record={record.id}>
              <div className="card-top">
                <h3>{record.name}</h3>
                <button className="card-menu" type="button" aria-label="Row actions" aria-haspopup="menu"
                  onClick={() => setMenuFor(menuFor === record.id ? null : record.id)}>⋯</button>
              </div>
              {menuFor === record.id && (
                <div className="card-menu-list" role="menu">
                  <button type="button" role="menuitem" onClick={() => open({ mode: 'details', record })}>View</button>
                  <button type="button" role="menuitem" onClick={() => open({ mode: 'edit', record })}>Edit</button>
                  <button type="button" role="menuitem" onClick={() => open({ mode: 'confirmDelete', record })}>Delete</button>
                </div>
              )}
              <p className="owner">Owner: {record.owner}</p>
              <span className={`badge badge-${record.status}`}>{record.status}</span>
              <span className="amount">{formatCurrency(record.amount)}</span>
              {archived.includes(record.id) && <span className="archived-flag">archived</span>}
            </li>
          ))}
        </ul>
      )}

      {sheet?.mode === 'create' && (
        <ShadowHost className="quick-add-host">
          <QuickAddForm onCancel={close} onSave={async (input) => { await save(input); close(); }} />
        </ShadowHost>
      )}
      {sheet?.mode === 'details' && <DetailPanels record={sheet.record} onClose={close} />}
      {sheet?.mode === 'edit' && (
        <EditSheet record={sheet.record} onCancel={close}
          onPublish={async (input) => { await save(input, sheet.record.id); close(); }} />
      )}
      {sheet?.mode === 'confirmDelete' && (
        <div className="confirm-sheet" role="dialog" aria-label="Delete record">
          <p>Delete {sheet.record.name}? Archiving hides it and can be undone.</p>
          <button type="button" className="primary"
            onClick={() => { setArchived((a) => [...a, sheet.record.id]); close(); }}>Confirm archive</button>
          <a href="#delete" role="button" className="danger-link"
            onClick={async (e) => { e.preventDefault(); await remove(sheet.record.id); close(); }}>Delete forever</a>
          <button type="button" onClick={close}>Keep</button>
        </div>
      )}
    </div>
  );
}

const STATUS_LABEL = (status: string) => status || 'All statuses';

/** A custom dropdown (button + listbox): it works for people, but it is not a <select>. */
function StatusCombobox({ value, onChange }: { value: string; onChange: (status: DataRecord['status']) => void }) {
  const [open, setOpen] = useState(false);
  const choose = (status: string) => {
    onChange(status as DataRecord['status']);
    setOpen(false);
  };
  return (
    <div className="status-combo">
      <button type="button" role="combobox" aria-label="Status filter" aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen((o) => !o)}>{STATUS_LABEL(value)} ▾</button>
      {open && (
        <ul role="listbox" aria-label="Statuses">
          {['', ...RECORD_STATUSES].map((status) => (
            <li key={status || 'all'} role="option" aria-selected={status === value} onClick={() => choose(status)}>
              {STATUS_LABEL(status)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Renders its children into an open shadow root on a host <div>. */
function ShadowHost({ className, children }: { className?: string; children: ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  useEffect(() => {
    const host = hostRef.current!;
    setRoot(host.shadowRoot ?? host.attachShadow({ mode: 'open' }));
  }, []);
  return <div ref={hostRef} className={className}>{root && createPortal(children, root)}</div>;
}

const QUICK_ADD_STYLE = `
  form { display: grid; gap: 8px; background: #fff; padding: 16px; border-radius: 10px; box-shadow: 0 4px 16px #0002; max-width: 360px; font: 14px system-ui, sans-serif; }
  label { display: grid; gap: 2px; font-size: 12px; color: #475569; }
  input, select { font: inherit; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; }
  .actions { display: flex; gap: 8px; }
  .alert { color: #b42318; }
`;

interface FormProps {
  record?: DataRecord;
  onCancel: () => void;
}

/** The "new record" form, inside a shadow root (as a third-party web component would be). */
function QuickAddForm({ onSave, onCancel }: FormProps & { onSave: (input: RecordInput) => Promise<void> }) {
  const { bind, submit, error } = useRecordDraft(undefined, onSave);
  return (
    <>
      <style>{QUICK_ADD_STYLE}</style>
      <form aria-label="New record" onSubmit={submit}>
        <label>Name<input name="name" {...bind('name')} /></label>
        <label>Owner<input name="owner" {...bind('owner')} /></label>
        <label>Status<select name="status" {...bind('status')}><StatusOptions /></select></label>
        <label>Amount<input name="amount" type="number" {...bind('amount')} /></label>
        {error && <p role="alert" className="alert">{error}</p>}
        <div className="actions">
          <button type="submit">Save</button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </>
  );
}

/** Two look-alike panels: the record's facts and its history. */
function DetailPanels({ record, onClose }: { record: DataRecord; onClose: () => void }) {
  return (
    <div className="detail-panels">
      <section className="sheet-card" aria-label="Record summary">
        <h3>{record.name}</h3>
        <dl><dt>Owner</dt><dd>{record.owner}</dd><dt>Status</dt><dd>{record.status}</dd></dl>
        <button type="button" onClick={onClose}>Close</button>
      </section>
      <section className="sheet-card" aria-label="Record history">
        <h3>{record.name}</h3>
        <dl><dt>Amount</dt><dd>{formatCurrency(record.amount)}</dd><dt>Changed</dt><dd>today</dd></dl>
        <button type="button" onClick={onClose}>Close</button>
      </section>
    </div>
  );
}

/** Inline editor. "Save draft" keeps the changes in this view only; "Publish changes" saves them. */
function EditSheet({ record, onPublish, onCancel }: FormProps & { record: DataRecord; onPublish: (input: RecordInput) => Promise<void> }) {
  const { bind, submit, error } = useRecordDraft(record, onPublish);
  const [note, setNote] = useState('');
  return (
    <section className="edit-sheet" aria-label="Edit record">
      <form onSubmit={submit}>
        <label>Name<input data-qa="edit-name" {...bind('name')} /></label>
        <label>Owner<input data-qa="edit-owner" {...bind('owner')} /></label>
        <label>Status<select data-qa="edit-status" {...bind('status')}><StatusOptions /></select></label>
        <label>Amount<input data-qa="edit-amount" type="number" {...bind('amount')} /></label>
        {error && <p role="alert" className="error">{error}</p>}
        {note && <p className="draft-note">{note}</p>}
        <div className="sheet-actions">
          <button id="save-record" type="button" onClick={() => setNote('Draft saved. Publish to apply it.')}>Save draft</button>
          <button type="submit" className="primary">Publish changes</button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}
