/**
 * Set up Coil: the first-run guide on Overview, three steps with one main action each.
 *
 *   1. Your main account: the one your pay goes into, with a balance on a date you know.
 *   2. A statement for it, or "I'll add transactions by hand".
 *   3. Your pay and the month it pays for, or "My income is irregular".
 *
 * Where you are is kept in settings (setup_guide), so leaving for later and coming back, on any device,
 * resumes at the same step. An existing household (accounts with transactions, or pay already set up)
 * never sees it.
 */
import { type DB, getSetting, setSetting, tx } from './db.ts';
import { addMonths, isIsoDate, monthOf, todayIso } from './dates.ts';
import { ValidationError, assertPence } from './money.ts';
import { createAccount, updateAccount } from './admin.ts';
import { createRecurring, dateInMonth } from './recurring.ts';
import { fundedMonth, yourPay } from './paycycle.ts';
import { lastWorkingDay } from './calendar.ts';

export interface SetupState {
  step: 1 | 2 | 3 | 4;
  later: boolean;
  accountId: number | null;
  statement: 'imported' | 'manual' | null;
  pay: 'confirmed' | 'irregular' | null;
}

const KEY = 'setup_guide';
const START: SetupState = { step: 1, later: false, accountId: null, statement: null, pay: null };

function read(db: DB): SetupState | null {
  const raw = getSetting(db, KEY, '');
  if (!raw) return null;
  try { return { ...START, ...JSON.parse(raw) }; } catch { return null; }
}
const write = (db: DB, s: SetupState) => setSetting(db, KEY, JSON.stringify(s));

/** Accounts with anything in them, or pay already set up: someone who doesn't need the guide. */
function established(db: DB): boolean {
  const used = db.prepare('SELECT 1 FROM postings LIMIT 1').get();
  return !!used || !!yourPay(db);
}

export function setupStatus(db: DB, today = todayIso()) {
  let state = read(db);
  if (!state) {
    if (established(db)) return { show: false as const, state: null, account: null, suggestion: null };
    state = { ...START };
  }
  if (state.step === 4) return { show: false as const, state, account: null, suggestion: null };
  const account = state.accountId != null
    ? (db.prepare('SELECT id, name, type FROM accounts WHERE id = ?').get(state.accountId) as { id: number; name: string; type: string } | undefined) ?? null
    : null;
  // The account was deleted: start again from step 1.
  if (state.accountId != null && !account) state = { ...START };
  // A statement imported from the Import page moves the guide on by itself.
  if (state.step === 2 && account && db.prepare('SELECT 1 FROM import_batches WHERE account_id = ?').get(account.id)) {
    state = { ...state, step: 3, statement: 'imported' };
    write(db, state);
  }
  return { show: true as const, state, account, suggestion: account && state.step === 3 ? suggestPay(db, account.id, today) : null };
}

/**
 * Coil finds, you confirm: the biggest money in to the main account in the last two months, if any,
 * with the rule its date fits (the last working day, or a fixed day).
 */
function suggestPay(db: DB, accountId: number, today: string) {
  const row = db.prepare(
    `SELECT t.date, t.description, p.amount FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND t.kind = 'income' AND p.amount > 0 AND t.date >= date(?, '-62 days')
     ORDER BY p.amount DESC, t.date DESC LIMIT 1`,
  ).get(accountId, today) as { date: string; description: string; amount: number } | undefined;
  if (!row) return null;
  const lwd = lastWorkingDay(monthOf(row.date)) === row.date;
  return { amount: row.amount, name: row.description, date: row.date, schedule: lwd ? 'last_working_day' as const : 'fixed' as const, day: Number(row.date.slice(8, 10)) };
}

/** The next payday on or after today by a rule, and the month that pay funds. */
export function payPreview(db: DB, schedule: 'fixed' | 'last_working_day', day: number, today = todayIso()) {
  if (schedule === 'fixed' && !(Number.isInteger(day) && day >= 1 && day <= 31)) throw new ValidationError('Choose a day between 1 and 31');
  const rule = { schedule, start_date: `2000-01-${String(schedule === 'fixed' ? day : 1).padStart(2, '0')}` };
  const here = dateInMonth(rule, monthOf(today));
  const payday = here >= today ? here : dateInMonth(rule, addMonths(monthOf(today), 1));
  return { payday, funds: fundedMonth(db, payday) };
}

type Action =
  | { action: 'account'; name: string; type?: string; balance: number; balanceDate: string }
  | { action: 'statement'; how: 'manual' }
  | { action: 'pay'; amount: number; schedule: 'fixed' | 'last_working_day'; day?: number; name?: string }
  | { action: 'irregular' }
  | { action: 'later' } | { action: 'resume' } | { action: 'done' };

export function setupStep(db: DB, body: Action, today = todayIso()) {
  const state = read(db) ?? { ...START };
  const next = (s: Partial<SetupState>) => { const out = { ...state, ...s }; write(db, out); return setupStatus(db, today); };
  switch (body?.action) {
    case 'account': {
      const balance = assertPence(body.balance, 'Balance');
      if (!isIsoDate(body.balanceDate) || body.balanceDate > today) throw new ValidationError('Choose a date up to today for the balance');
      const type = body.type === 'savings' || body.type === 'cash' ? body.type : 'current';
      // A new database starts with an unused "Current account": set that one up rather than adding a second.
      const starter = type === 'current' ? db.prepare(
        `SELECT a.id FROM accounts a WHERE a.type = 'current' AND a.name = 'Current account' AND a.archived = 0 AND a.parent_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM postings p WHERE p.account_id = a.id) ORDER BY a.id LIMIT 1`).get() as { id: number } | undefined : undefined;
      const input = { name: body.name, type, balance, balanceDate: body.balanceDate } as any;
      const accountId = tx(db, () => { if (starter) { updateAccount(db, starter.id, input); return starter.id; } return createAccount(db, input); });
      return next({ step: 2, later: false, accountId });
    }
    case 'statement':
      if (state.step !== 2) throw new ValidationError('Set up your main account first');
      return next({ step: 3, statement: 'manual', later: false });
    case 'pay': {
      if (state.step !== 3 || state.accountId == null) throw new ValidationError('Set up your main account first');
      const amount = assertPence(body.amount, 'Pay');
      if (amount <= 0) throw new ValidationError('Pay must be more than £0');
      const { payday } = payPreview(db, body.schedule, body.day ?? 1, today);
      const category = db.prepare("SELECT id FROM categories WHERE kind = 'income' AND parent_id IS NULL AND name LIKE 'Salary%' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
      createRecurring(db, { name: body.name?.trim() || 'Salary', type: 'income', amount, frequency: 'monthly', startDate: payday, schedule: body.schedule,
        accountId: state.accountId, categoryId: category?.id ?? null });
      return next({ step: 4, pay: 'confirmed', later: false });
    }
    case 'irregular':
      if (state.step !== 3) throw new ValidationError('Set up your main account first');
      return next({ step: 4, pay: 'irregular', later: false });
    case 'later': return next({ later: true });
    case 'resume': return next({ later: false });
    case 'done': return next({ step: 4, later: false });
    default: throw new ValidationError('Unknown step');
  }
}
