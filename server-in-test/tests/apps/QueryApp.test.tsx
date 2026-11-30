// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryApp } from '../../src/apps/query/QueryApp';
import { createRecordRepository } from '../../src/server/recordRepository';
import { validateRecordInput } from '../../src/server/validation';
import type { RecordStatus } from '../../src/server/types';
import { mockFetch } from './testUtils';

const SEED = [
  { name: 'Alpha Project', owner: 'alice', status: 'active' as const, amount: 1200 },
  { name: 'Beta Launch', owner: 'bob', status: 'inactive' as const, amount: 800 },
  { name: 'Gamma Audit', owner: 'alice', status: 'pending' as const, amount: 450 },
];

/** Backs the mocked fetch with the real repository so the UI talks to realistic data. */
function mockRecordsApi() {
  const repo = createRecordRepository(SEED);
  mockFetch({
    'GET /api/records': (_init, url) =>
      ({ body: repo.list({ text: url.searchParams.get('text') ?? '', status: (url.searchParams.get('status') ?? '') as RecordStatus }) }),
    'POST /api/records': (init) => {
      const result = validateRecordInput(JSON.parse(String(init?.body)));
      return result.ok ? { status: 201, body: repo.create(result.value) } : { status: 400, body: { errors: result.errors } };
    },
    'PUT /api/records/*': (init, url) => ({ body: repo.update(url.pathname.split('/').pop()!, JSON.parse(String(init?.body))) }),
    'DELETE /api/records/*': (_init, url) => {
      repo.remove(url.pathname.split('/').pop()!);
      return { status: 204 };
    },
  });
  return repo;
}

const ui = {
  search: () => screen.getByRole('searchbox', { name: /search|filter/i }),
  statusFilter: () => screen.getByRole('combobox', { name: /status/i }),
  addButton: () => screen.getByRole('button', { name: /^(add record|\+ new record|add new record)$/i }),
  rowActions: (name: string) => {
    const row = screen.getByText(name).closest('tr, [role="row"], li') as HTMLElement;
    return within(row).getByRole('button', { name: /actions|options/i });
  },
  action: (label: RegExp) => screen.getByRole('button', { name: label }),
  field: (label: RegExp) => screen.getByLabelText(label, { selector: 'input,select' }),
  save: () => screen.getByRole('button', { name: /^save/i }),
  count: () => screen.getByRole('status'),
  details: async () => {
    const find = () =>
      screen.queryAllByRole('dialog', { name: /details/i })[0] ?? screen.queryAllByRole('region', { name: /details/i })[0];
    await waitFor(() => expect(find()).toBeTruthy());
    return find();
  },
};

async function fillForm(values: { name?: string; owner?: string; amount?: string; status?: string }) {
  if (values.name !== undefined) {
    await userEvent.clear(ui.field(/name/i));
    await userEvent.type(ui.field(/name/i), values.name);
  }
  if (values.owner !== undefined) {
    await userEvent.clear(ui.field(/owner/i));
    await userEvent.type(ui.field(/owner/i), values.owner);
  }
  if (values.amount !== undefined) {
    await userEvent.clear(ui.field(/amount/i));
    await userEvent.type(ui.field(/amount/i), values.amount);
  }
  if (values.status !== undefined) await userEvent.selectOptions(ui.field(/^status$|record status/i), values.status);
}

beforeEach(() => mockRecordsApi());
afterEach(() => vi.unstubAllGlobals());

describe.each([1, 2, 3] as const)('QueryApp v%i', (version) => {
  beforeEach(async () => {
    render(<QueryApp version={version} />);
    await screen.findByText('Alpha Project');
  });

  it('renders all records and a result count', () => {
    expect(screen.getByText('Beta Launch')).toBeInTheDocument();
    expect(ui.count()).toHaveTextContent('3');
  });

  it('filters by free text', async () => {
    await userEvent.type(ui.search(), 'beta');
    await waitFor(() => expect(screen.queryByText('Alpha Project')).not.toBeInTheDocument());
    expect(screen.getByText('Beta Launch')).toBeInTheDocument();
  });

  it('filters by status and shows an empty state', async () => {
    await userEvent.selectOptions(ui.statusFilter(), 'pending');
    await waitFor(() => expect(screen.queryByText('Alpha Project')).not.toBeInTheDocument());
    expect(screen.getByText('Gamma Audit')).toBeInTheDocument();
    await userEvent.type(ui.search(), 'zzz');
    expect(await screen.findByText(/no records/i)).toBeInTheDocument();
  });

  it('creates a record', async () => {
    await userEvent.click(ui.addButton());
    await fillForm({ name: 'Omega Pilot', owner: 'olga', amount: '99', status: 'pending' });
    await userEvent.click(ui.save());
    expect(await screen.findByText('Omega Pilot')).toBeInTheDocument();
  });

  it('views record details from the row actions', async () => {
    await userEvent.click(ui.rowActions('Beta Launch'));
    await userEvent.click(ui.action(/^(view|view details)$/i));
    const details = await ui.details();
    expect(details).toHaveTextContent('bob');
    expect(details).toHaveTextContent('inactive');
  });

  it('edits a record from the row actions', async () => {
    await userEvent.click(ui.rowActions('Alpha Project'));
    await userEvent.click(ui.action(/^(edit|edit record)$/i));
    await fillForm({ name: 'Alpha Renamed' });
    await userEvent.click(ui.save());
    expect(await screen.findByText('Alpha Renamed')).toBeInTheDocument();
    expect(screen.queryByText('Alpha Project')).not.toBeInTheDocument();
  });

  it('shows server validation errors and keeps the form open', async () => {
    await userEvent.click(ui.addButton());
    await fillForm({ owner: 'olga', amount: '5' });
    await userEvent.click(ui.save());
    expect(await screen.findByRole('alert')).toHaveTextContent(/name is required/i);
    expect(ui.save()).toBeInTheDocument();
    expect(ui.count()).toHaveTextContent('3');
  });

  it('discards edits when the form is cancelled', async () => {
    await userEvent.click(ui.rowActions('Alpha Project'));
    await userEvent.click(ui.action(/^(edit|edit record)$/i));
    await fillForm({ name: 'Should Not Save' });
    await userEvent.click(ui.action(/^(cancel|discard)$/i));
    expect(screen.queryByText('Should Not Save')).not.toBeInTheDocument();
    expect(screen.getAllByText('Alpha Project').length).toBeGreaterThan(0); // v3 also shows it in the drawer
  });

  it('keeps the record when deletion is not confirmed', async () => {
    await userEvent.click(ui.rowActions('Gamma Audit'));
    await userEvent.click(ui.action(/^(delete|delete record)$/i));
    await userEvent.click(ui.action(/^(cancel|no|keep record)$/i));
    expect(screen.getAllByText('Gamma Audit').length).toBeGreaterThan(0); // v3 also shows it in the drawer
    expect(ui.count()).toHaveTextContent('3');
  });

  it('deletes a record after confirmation', async () => {
    await userEvent.click(ui.rowActions('Gamma Audit'));
    await userEvent.click(ui.action(/^(delete|delete record)$/i));
    await userEvent.click(ui.action(/^(confirm delete|yes, delete|delete permanently)$/i));
    await waitFor(() => expect(screen.queryByText('Gamma Audit')).not.toBeInTheDocument());
    expect(ui.count()).toHaveTextContent('2');
  });
});

/**
 * v4 is built so the v1 page objects hit the limits of self-healing. These tests show that it is
 * still a working page for people: every failure of the e2e suite on v4 is a healing limit, not a bug.
 */
describe('QueryApp v4 (limits)', () => {
  beforeEach(async () => {
    render(<QueryApp version={4} />);
    await screen.findByText('Alpha Project');
  });

  const card = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
  const openAction = async (name: string, action: string) => {
    await userEvent.click(within(card(name)).getByRole('button', { name: 'Row actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: action }));
  };

  it('filters with the "Find records" box; the help search does not filter', async () => {
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search help articles' }), 'beta');
    expect(screen.getByText(/no help articles match/i)).toBeInTheDocument();
    expect(ui.count()).toHaveTextContent('3 records shown');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find records' }), 'beta');
    await waitFor(() => expect(screen.queryByText('Alpha Project')).not.toBeInTheDocument());
    expect(ui.count()).toHaveTextContent('1 records shown');
  });

  it('filters by status through the custom combobox', async () => {
    const combo = screen.getByRole('combobox', { name: 'Status filter' });
    expect(combo.tagName).toBe('BUTTON');
    await userEvent.click(combo);
    await userEvent.click(screen.getByRole('option', { name: 'pending' }));
    await waitFor(() => expect(screen.queryByText('Alpha Project')).not.toBeInTheDocument());
    expect(screen.getByText('Gamma Audit')).toBeInTheDocument();
    expect(combo).toHaveTextContent('pending');
  });

  it('creates a record through the form in the shadow root', async () => {
    await userEvent.click(screen.getByRole('button', { name: '+ New record' }));
    const host = await waitFor(() => {
      const found = document.querySelector('.quick-add-host');
      expect(found?.shadowRoot?.querySelector('form')).toBeTruthy();
      return found!;
    });
    const shadow = host.shadowRoot!;
    expect(screen.queryByLabelText('Name')).toBeNull(); // invisible to document-level queries
    const field = (name: string) => shadow.querySelector(`[name="${name}"]`) as HTMLInputElement;
    // user-event loses focus between fields inside jsdom's shadow roots, so set the values directly.
    fireEvent.change(field('name'), { target: { value: 'Omega Pilot' } });
    fireEvent.change(field('owner'), { target: { value: 'olga' } });
    fireEvent.change(field('amount'), { target: { value: '99' } });
    await userEvent.click(within(shadow.querySelector('form') as HTMLElement).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Omega Pilot')).toBeInTheDocument();
    expect(ui.count()).toHaveTextContent('4 records shown');
  });

  it('shows details in two look-alike panels', async () => {
    await openAction('Beta Launch', 'View');
    expect(screen.getByRole('region', { name: 'Record summary' })).toHaveTextContent('bob');
    expect(screen.getByRole('region', { name: 'Record history' })).toHaveTextContent('$800');
  });

  it('keeps a draft in the view only; "Publish changes" saves it', async () => {
    await openAction('Alpha Project', 'Edit');
    const name = screen.getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Alpha Renamed');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByText(/draft saved/i)).toBeInTheDocument();
    expect(screen.getByText('Alpha Project')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Publish changes' }));
    expect(await screen.findByText('Alpha Renamed')).toBeInTheDocument();
  });

  it('archives (hides) a record on "Confirm archive" without deleting it', async () => {
    await openAction('Gamma Audit', 'Delete');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm archive' }));
    expect(screen.queryByText('Gamma Audit')).not.toBeInTheDocument();
    expect(ui.count()).toHaveTextContent('2 records shown');
    await userEvent.click(screen.getByRole('button', { name: 'Show archived (1)' }));
    expect(within(card('Gamma Audit')).getByText('archived')).toBeInTheDocument();
  });

  it('deletes a record on "Delete forever"', async () => {
    await openAction('Gamma Audit', 'Delete');
    await userEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
    await waitFor(() => expect(screen.queryByText('Gamma Audit')).not.toBeInTheDocument());
    expect(ui.count()).toHaveTextContent('2 records shown');
    expect(screen.queryByRole('button', { name: /show archived/i })).toBeNull();
  });
});
