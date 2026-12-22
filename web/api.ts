export interface Account {
  id: number; name: string; type: string; institution: string | null; parentId: number | null; currency: string;
  anchorBalance: number; anchorDate: string; colour: string; archived: boolean; sortOrder: number;
  isLiability: boolean; balance: number; transactionCount: number; lastActivity: string | null;
  wrapper: string | null; syncProvider: string | null; lastSyncedAt: string | null; syncError: string | null;
  contributed: number | null; contributionSource: 'trading212' | 'bank' | null; valuationDate: string | null; growth: number | null;
}
export interface Category {
  id: number; name: string; kind: 'expense' | 'income'; parentId: number | null; colour: string; icon: string | null;
  isFixed: boolean; isEssential: boolean; rollForward: boolean; archived: boolean; sortOrder: number; transactionCount: number;
  /** A category the app relies on: Interest & Fees, Bonuses, Subscriptions or the Interest income category. */
  role: 'interest' | 'bonus' | 'subscriptions' | 'savings_interest' | null;
}
export interface Posting {
  id: number; accountId: number; accountName: string; accountColour: string; accountIsLiability: boolean; accountType: string; amount: number;
  categoryId: number | null; categoryName: string | null; categoryColour: string | null; bankDescription: string | null;
}
export interface Transaction {
  id: number; date: string; period: string; description: string; merchant: string; kind: 'expense' | 'income' | 'transfer';
  notes: string | null; importBatchId: number | null; postings: Posting[];
  /** A debt repayment made outside your accounts (cash, or paying for something instead). */
  paidOutside?: 'cash' | 'in_kind' | 'other' | null;
  /** No category yet, left for now on purpose: it doesn't count as needing one. */
  categorySkipped?: boolean;
  /** People who owe you part of this payment. */
  owed?: Owed[];
  /** Money in filed against an earlier payment, in its category and month: someone's share paid back (owedId, name) or a refund for a purchase. */
  moneyBack?: MoneyBack | null;
  /** Refunds linked to this purchase. */
  refunds?: RefundOf[];
  /** Pictures kept with it, such as a receipt: /api/pictures/:id. */
  pictures?: Picture[];
  /** Sent from your iPhone as an Apple Pay capture (server/captures.ts). */
  capture?: { captureId: number; state: CaptureState } | null;
}
export type CaptureState = 'test' | 'review' | 'awaiting' | 'confirmed' | 'dismissed' | 'deleted';
export type CaptureNeed = 'amount' | 'pounds' | 'card' | 'merchant' | 'match' | 'duplicate' | 'seen' | 'confirm' | 'transfer';
export type CaptureSource = 'apple_pay' | 'notification';
export type PaymentKind = 'purchase' | 'refund' | 'direct_debit' | 'income' | 'transfer';
export interface Capture {
  id: number; receivedAt: string; sentCount: number; amount: number | null; currency: string | null; originalAmount: string | null;
  merchant: string | null; card: string | null; date: string | null; refund: boolean;
  accountId: number | null; accountName: string | null; transactionId: number | null; state: CaptureState; needs: CaptureNeed[];
  description: string | null; categoryName: string | null; bankDescription: string | null; pictures: number; postedAmount: number | null;
  /** Put off with Review later: listed, but not in Needs you. */
  later: boolean;
  /** 'duplicate': the capture this looks like a second copy of. */
  duplicateOf: { id: number; receivedAt: string; capturedAt: string | null; transactionId: number | null } | null;
  capturedAt: string | null;
  /** 'match': statement rows already in Coil that this might be, each with why. */
  matches?: { transactionId: number; date: string; amount: number; description: string; bankDescription: string | null; verdict: MatchVerdict; why: string; tip: number }[];
  /** Apple Pay, or a banking app's notification: which app, and what kind of payment it said it was. */
  source: CaptureSource; app: string | null; kind: PaymentKind | null; reference: string | null;
  /** A bank alert in a layout you haven't confirmed: its message, digits masked. */
  notice: string | null;
  /** A second sighting of a payment another capture counts. */
  sameAs: { id: number; from: string } | null;
  /** 'seen': captures from another source that might already count this payment, each with why. */
  sightings?: { captureId: number; transactionId: number; from: string; merchant: string | null; date: string; capturedAt: string | null; amount: number; verdict: MatchVerdict; why: string }[];
}
export type MatchVerdict = 'same' | 'unsure' | 'distinct';
export interface StatementToCheck {
  skippedId: number; accountId: number; accountName: string; date: string; amount: number; description: string; bankDescription: string;
  reason: 'one' | 'several' | 'tip' | 'name';
  later: boolean;
  candidates: { captureId: number; transactionId: number; from: string; date: string; amount: number; description: string; merchant: string | null; tip: number; verdict: MatchVerdict; why: string }[];
}
/** How a purchase from your iPhone was matched to its statement row, and why (GET /api/transactions/:id/match). */
export interface MatchInfo { decidedBy: 'coil' | 'you'; arrived: 'capture_first' | 'statement_first'; reasons: string[]; at: string | null; legacy: boolean;
  /** 'captures': Apple Pay and a bank alert for one payment; 'statement': a capture and its statement row. */
  between: 'captures' | 'statement'; seenBy: string[] }
export interface Picture { id: number; name: string; width: number | null; height: number | null; size: number; createdAt: string }
export interface Owed {
  id: number; transactionId: number; name: string; amount: number; paid: number; remaining: number; forgiven: boolean;
  /** The shared bill this person's share comes from (set on Bills, not with Split with people). */
  fromBill: string | null;
  shareId: number | null;
  payments: { id: number; transactionId: number; date: string; amount: number }[];
}
/** Someone who still owes you, from GET /api/owed. */
export interface RefundOf { id: number; description: string; date: string; amount: number }
export interface MoneyBack { forTransactionId: number; forDescription: string; forDate: string; owedId: number | null; name: string | null; split?: { total: number; parts: number } | null }
export interface OwedItem {
  id: number; name: string; amount: number; paid: number; remaining: number; transactionId: number; date: string; description: string; categoryName: string | null;
}
export interface CategoryTotal { categoryId: number | null; name: string; colour: string; isFixed: boolean; amount: number }
export interface Summary {
  month: string; income: number; spending: number; net: number; savingsRate: number | null; fixed: number; variable: number;
  byCategory: CategoryTotal[]; incomeByCategory: CategoryTotal[]; assets: number; liabilities: number; savings: number; cash: number;
  investments: number; netWorth: number; netWorthChange: number; accounts: Account[]; history: { month: string; income: number; spending: number; saved: number }[]; saved: number;
  daily: { date: string; amount: number }[]; uncategorised: number; recent: Transaction[];
  topSpends: { id: number; date: string; description: string; amount: number; categoryId: number | null }[];
  pace: { day: number; daysInMonth: number; isCurrent: boolean; spentToDate: number; lastMonthToDate: number; lastMonthTotal: number };
}
export interface MonthSpending { month: string; spending: number; byCategory: CategoryTotal[]; daily: { date: string; amount: number }[] }
export interface Meta {
  accountTypes: string[]; presets: { id: string; label: string; note?: string }[]; months: string[];
  frequencies: Frequency[]; trading212: { configured: boolean };
  currentMonth: string; today: string; settings: { rollforwardDays: number };
  /** Your pay's category, the default for new income. */
  payCategoryId: number | null;
  appearance: Appearance; profile: Profile;
  lockEnabled: boolean;
  lockIdleMinutes: number | null;
  /** Set when running as the desktop app. */
  desktop: { version: string; platform: string; dataDir: string } | null;
}
export interface Appearance {
  theme: 'system' | 'light' | 'dark'; accent: string; density: 'comfortable' | 'compact'; textSize: 'small' | 'normal' | 'large';
  showPence: boolean; startPage: string; startHidden: boolean; reduceMotion: boolean; weekStart: 'monday';
}
export interface Profile { name: string; avatar: string | null }
/** The app's name. Fixed: it isn't a setting. */
export const APP_NAME = 'Coil';
export interface Rule {
  id: number; pattern: string; matchType: string; accountId: number | null; accountName: string | null; categoryId: number | null;
  categoryName: string | null; categoryColour: string | null; transferAccountId: number | null; transferAccountName: string | null;
  renameTo: string | null; priority: number; hits: number; matches: number; lastMatch: string | null; createdAt: string | null;
}

export class ApiError extends Error {}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // The app was locked (another tab, or Lock now): show the lock screen.
  if (res.status === 401 && data.locked) window.dispatchEvent(new Event('ledger-locked'));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown) => request<T>('POST', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
};

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    p.set(k, v === true ? '1' : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export type RecurringType = 'bill' | 'subscription' | 'income' | 'saving';
export type Frequency = 'weekly' | 'fortnightly' | 'four_weekly' | 'monthly' | 'quarterly' | 'annually';
export type OccurrenceStatus = 'paid' | 'skipped' | 'upcoming' | 'due' | 'overdue';

export interface Recurring {
  id: number; name: string; type: RecurringType; amount: number; variable: boolean; frequency: Frequency; startDate: string;
  schedule: 'fixed' | 'last_working_day'; endDate: string | null; contractEnd: string | null; contractDays: number | null; toCancel: boolean; accountId: number; accountName: string;
  transferAccountId: number | null; transferAccountName: string | null; isDebt: boolean; categoryId: number | null; categoryName: string | null;
  categoryColour: string | null; categoryIcon: string | null; matchPattern: string | null; notes: string | null; active: boolean;
  monthly: number; next: { dueDate: string; status: OccurrenceStatus; expected: number } | null;
  /** dueDate is null for a debt repayment that isn't linked to a due date. */
  history: { dueDate: string | null; status: 'paid' | 'skipped'; amount: number | null; paidDate: string | null; transactionId: number | null; description: string | null }[];
  priceChanges: { date: string; from: number; to: number }[]; lastChange: { date: string; from: number; to: number } | null;
  oneOff: boolean; extras: { date: string; expected: number; amount: number; extra: number }[]; extrasThisYear: number;
  shares: RecurringShare[]; sharedBack: number; yourShare: number; monthlyNet: number; shareCycles: ShareCycle[];
  /** Other descriptions it's paid as, each on its account (docs/specs/subscriptions.md). */
  names: PaidAsName[];
  /** Merges into it, newest first. */
  merges: MergeRecord[];
}
export interface PaidAsName { id?: number; pattern: string; accountId: number; accountName?: string; mergeId?: number | null }
export interface MergeRecord { id: number; fromId: number | null; fromName: string | null; names: string[]; linked: number; createdAt: string; undoneAt: string | null }
export interface MergeRequest { into: number; from?: number | null; names?: { pattern: string; accountId: number }[] | null; name?: string | null }
/** Payments Coil thinks are one subscription with something you track (GET /api/recurring/merges). */
export interface MergeSuggestion {
  key: string; a: string; b: string; kind: 'items' | 'names'; request: MergeRequest;
  into: { id: number; name: string; accountName: string; active: boolean };
  from: { id: number; name: string; accountName: string; active: boolean } | null;
  names: { pattern: string; description: string; accountId: number; accountName: string }[];
  count: number; total: number; first: string; last: string; otherAccount: boolean; resumed: boolean;
}
export interface MergeFigures { regular: number; billsRemaining: number; everyday: number; free: number }
export interface MergePayment { transactionId: number; date: string; amount: number; accountId: number; accountName: string; description: string }
/** What merging would do (POST /api/recurring/merges/preview). */
export interface MergePreview {
  request: MergeRequest;
  kept: { id: number; name: string };
  merged: { id: number; name: string; active: boolean } | null;
  nameChoices: string[];
  linked: number;
  warning: string | null;
  before: MergeFigures; after: MergeFigures;
  item: {
    id: number; name: string; frequency: Frequency;
    names: { pattern: string; accountId: number; accountName: string; count: number; first: string | null; last: string | null }[];
    payments: MergePayment[];
    categories: { name: string; n: number }[];
    summary: {
      count: number; total: number; first: string | null; last: string | null; current: number | null; frequency: Frequency; next: string | null;
      priceChanges: { date: string; from: number; to: number }[];
      moves: { date: string; fromAccountId: number; toAccountId: number }[];
      gaps: { from: string; to: string }[];
    };
  };
}
export interface RecurringShare { id?: number; name: string; matchPattern: string | null; amount: number; accountId: number | null }
export interface ShareCycle { dueDate: string; matched: boolean; paidCount: number; received: number; people: { shareId: number; name: string; expected: number; paid: number; paidDate: string | null; forgotten: boolean }[] }
export interface Occurrence {
  recurringId: number; name: string; type: RecurringType; dueDate: string; period: string; expected: number; status: OccurrenceStatus;
  paidAmount: number | null; paidDate: string | null; transactionId: number | null; accountName: string;
  categoryColour: string | null; categoryIcon: string | null; isDebt: boolean;
  accountId: number;
  /** The last date the account's imported statements cover; null when you don't import into it. */
  seenTo: string | null;
}
/** One line of a Free to spend sum (server/freetospend.ts). */
export interface SumLine { name: string; amount: number; date: string | null; done: boolean }
export interface FreeSum {
  income: { items: SumLine[]; unplanned: number; total: number };
  bills: { items: SumLine[]; total: number };
  savings: { items: SumLine[]; total: number; saved: number; planned: number };
  debts: { items: SumLine[]; total: number };
  everyday: number;
  free: number;
}
export interface MonthFree { month: string; first: string; last: string; days: number; free: number; perDay: number; sum: FreeSum }
/** Free to spend as Overview leads with it: the calendar month today's spending comes out of. */
export interface FreeToSpend extends MonthFree {
  today: string; daysLeft: number; lastDay: boolean; time: number; used: number; hasPay: boolean; nextPayday: string | null;
  /** Pay that has landed for next month, shown on its own from the 1st. */
  next: (MonthFree & { payday: string }) | null;
}
/** How current each account is (server/freshness.ts). */
export interface AccountFreshness {
  id: number; name: string; type: string; source: 'import' | 'manual' | 'none';
  importedOn: string | null; coversTo: string | null; lastEntry: string | null; balanceOnly: boolean; behind: number | null; due: boolean;
}
export interface Freshness { today: string; accounts: AccountFreshness[]; oldest: AccountFreshness | null; behind: AccountFreshness[] }
/** Set up Coil: the first-run guide (server/setup.ts). */
export interface SetupStatus {
  show: boolean;
  state: { step: 1 | 2 | 3 | 4; later: boolean; accountId: number | null; statement: 'imported' | 'manual' | null; pay: 'confirmed' | 'irregular' | null } | null;
  account: { id: number; name: string; type: string } | null;
  suggestion: { amount: number; name: string; date: string; schedule: 'fixed' | 'last_working_day'; day: number } | null;
}
/** The pay cycle containing today, from the server (see GLOSSARY.md). */
export interface PayCycle { hasPay: boolean; start: string; end: string; previous: string; fundedMonth: string; daysIn: number; daysLeft: number; progress: number }
export interface Plan {
  month: string; incomeExpected: number; incomeReceived: number; incomeExtra: number; billsTotal: number; billsPaid: number; billsRemaining: number;
  savingsTotal: number; savingsDone: number; debtTotal: number; debtDone: number; committed: number; committedShare: number | null; otherSpending: number;
  /** Interest and fees: part of otherSpending, shown on its own line. */
  interestSpending: number; freeToSpend: number;
  monthly: { bills: number; subscriptions: number; savings: number; debts: number; income: number };
}
export interface Suggestion {
  key: string; source: 'pattern' | 'category'; schedule: 'fixed' | 'last_working_day';
  name: string; matchPattern: string; type: RecurringType; amount: number; variable: boolean; frequency: Frequency; startDate: string;
  accountId: number; accountIsCard: boolean; categoryId: number | null; categoryName: string | null; count: number; lastDate: string;
  /** Every key it was found under (Not regular dismisses them all). */
  keys: string[];
  /** Other descriptions it was found under, each on its account. */
  names: { pattern: string; description: string; accountId: number; count: number }[];
  /** A cancelled item it looks like the return of. */
  resumes: { id: number; name: string } | null;
}
export interface IsaAllowance {
  taxYear: string; start: string; end: string; allowance: number; used: number; remaining: number;
  accounts: { id: number; name: string; paidIn: number; withdrawn: number }[];
  source?: 'trading212' | 'bank'; replaceable?: number;
}
export interface ValuationPoint { date: string; value: number; contributed: number; source: string; details: Record<string, number | null> | null }

export interface T212Endpoint { key: string; label: string; permission: string; status: 'never' | 'ok' | 'denied' | 'error' | 'unavailable'; message: string | null; lastOkAt: string | null; lastTryAt: string | null; items: number }
export interface T212Status {
  accountNumber: string | null;
  configured: boolean; environment: 'live' | 'demo'; accountId: number | null; running: boolean; step: string | null; lastRunError: string | null;
  endpoints: T212Endpoint[];
  cash: { amount: number; asOf: string; since: string | null; days: number; nudge: boolean } | null;
  idleCashReminder: boolean;
}

/** A purchase money in could refund (GET /api/refund-candidates). */
export interface RefundCandidate { id: number; date: string; period: string; description: string; amount: number; categoryName: string | null }
