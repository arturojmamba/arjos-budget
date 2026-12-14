import { freeToSpend } from './freetospend.ts';
import { unallocated, setKeepAtLeast, assignToBudget, recordMove } from './unallocated.ts';
import { buildDemo } from './demo.ts';
import { freshness } from './freshness.ts';
import { setupStatus, setupStep, payPreview } from './setup.ts';
import { weekScores } from './score.ts';
import { refuse } from './guard.ts';
import { allowedHosts, setAllowedHosts } from './devices.ts';
import { savingsInterest, setTaxBand } from './savingsinterest.ts';
import { balanceCheckins, confirmBalance, snoozeCheckin } from './checkins.ts';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from './db.ts';
import { getSetting, setSetting, backup, openDb } from './db.ts';
import { ValidationError } from './money.ts';
import { Lock, LOCK_COOKIE, IDLE_CHOICES, readCookie, sessionCookie, clearCookie } from './lock.ts';
import { createTransaction, updateTransaction, deleteTransaction, simpleToPostings, mergeIntoTransfer, skipCategory, ACCOUNT_TYPES, BY_YOU } from './ledger.ts';
import { listAccounts, listCategories, listTransactions, getTransaction, monthSummary, monthSpending, monthsWithData } from './queries.ts';
import {
  createAccount, updateAccount, deleteAccount, createCategory, updateCategory, deleteCategory, reorderCategories, bulkCategorise,
  testRules, deleteRule, listRules,
} from './admin.ts';
import { healthChecks } from './health.ts';
import { getAppearance, getProfile, saveAppearance, saveProfile, saveAvatar } from './personal.ts';
import { suggestRules, createRules } from './rulesuggest.ts';
import { previewPast, saveRule, undoRun, ruleRuns, whyCategory } from './rulepast.ts';
import { loadRules, categorise } from './importers/categorise.ts';
import { smartCategory } from './importers/smart.ts';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './db.ts';
import { trends, merchants, explore, compare, netWorthHistory, yearReview, reportYears } from './reports.ts';
import { listGoals, createGoal, updateGoal, deleteGoal, archiveGoal, reorderGoals, moveMoney, goalMoves } from './goals.ts';
import { previewImport, commitImport, undoImport, listImports, listSkipped, restoreSkipped, dismissSkipped } from './importers/import.ts';
import { PRESETS } from './importers/presets.ts';
import { monthOf, todayIso, addDays, daysInMonth } from './dates.ts';
import { readDocument, documentData, linkDocument } from './reader/read.ts';
import { receiptMatches, saveReceipt } from './reader/receipts.ts';
import {
  createRecurring, updateRecurring, reviewRecurring, deleteRecurring, listRecurring, occurrences, setPayment, suggestRecurring, dismissSuggestion, FREQUENCIES, STILL_TO_PAY_DAYS,
} from './recurring.ts';
import { listBudgets, createBudget, updateBudget, deleteBudget, reorderBudgets, suggestBudgets, budgetCategoryIds, budgetAccount, budgetGuide, updateGuide } from './budgets.ts';
import { listDebts, debtPlan, saveDebtPlan, saveDebt, createDebt, deleteDebtDetails, linkCandidates, linkToDebt, reviewRepayments, debtTimeline, archiveDebt, addRepaymentToBills, DEBT_TYPES, allLateArrivals, recordOutsideRepayment, updateOutsideRepayment } from './debts.ts';
import { setValuation, deleteValuation, investmentHistory, trading212Config, syncedAccounts } from './investments.ts';
import { resetTrading212, startSync, syncStatus, syncTrading212Full } from './t212.ts';
import { previewT212Csv, commitT212Csv, listT212CsvImports, undoT212Csv } from './t212csv.ts';
import { saveShares } from './shares.ts';
import { setOwed, linkPayback, forgiveOwed, outstandingOwed, paymentsInFor } from './owed.ts';
import { refundCandidates, linkRefunds } from './refunds.ts';
import { unlink as unlinkMoneyBack } from './moneyback.ts';
import { portfolio, holdingDetail, investmentAccounts } from './investing.ts';
import { isaStatus, isaAllowanceSummary } from './isa.ts';
import { setEarlierYearTransfer, setFlexibleIsa } from './contributions.ts';
import { payCycle, yourPay } from './paycycle.ts';
import { findDoubledPayments, mergeDoubledPayment } from './cardpayments.ts';
import { addMoneyPutIn, updateMoneyPutIn, deleteMoneyPutIn, listMoneyPutIn, needsOpeningChoice, openingIsValue, openingIsPutIn } from './putin.ts';
import { loadContext, simulate as simulatePurchase, type Context as AffordContext } from './afford.ts';
import { validateInput, listPlans, getPlan, createPlan, updatePlan, setPlanStatus, deletePlan, confirmPurchase } from './purchases.ts';
import { backupAndCopy, copyFolder, lastCopy, setCopyFolder, iCloudDrive, ICLOUD_SUBFOLDER } from './backupcopy.ts';
import { monthPlan } from './plan.ts';
import { performance } from './performance.ts';
import { payday, paydayStatus, setCheck, setPaydayBudgets, completePayday, reopenPayday, paydayLogs, addPaydayItem, deletePaydayItem } from './payday.ts';
import { notifySettings, updateNotifySettings } from './notify.ts';
import { inbox, markRead, deleteFromInbox } from './inbox.ts';
import { moneyFlow } from './moneyflow.ts';
import { addPicture, deletePicture, pictureData } from './pictures.ts';
import { receive, keyFromHeader, createKey, revokeKey, listKeys, listCaptures, captureView, completeCapture, dismissCapture, mapCard, unmapCard, listCards, statementReview, settleStatementRow, captureMatches, matchCapture, settleDuplicate, reviewLater, matchOf, unmatch, sourceStatus, setSource, tryNotice, sightingMatches, matchSighting, seenByOf } from './captures.ts';
import { BANKS, listLayouts, forgetLayout, listFailures, deleteFailure } from './notifications.ts';
import { coverOptions, previewCover, coverOverspend, undoCover, coverHistory } from './covers.ts';
import { mergeSuggestions, previewMerge, mergeRecurring, undoMerge, dismissMerge } from './merges.ts';
import { spendingExplorer, cutBack, habits, budgetRecord, cashFlow, compareDrivers, weekly } from './insights.ts';

type Handler = (ctx: { db: DB; params: Record<string, string>; query: URLSearchParams; body: any; session?: string; setCookie: (c: string) => void }) => unknown;

interface Route { method: string; pattern: RegExp; keys: string[]; handler: Handler }

const routes: Route[] = [];
function route(method: string, pathPattern: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(
    '^' + pathPattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$',
  );
  // createApp registers a few routes per database; a later app replaces an earlier one's (tests run several).
  const same = routes.findIndex((r) => r.method === method && r.pattern.source === pattern.source);
  if (same >= 0) routes.splice(same, 1, { method, pattern, keys, handler });
  else routes.push({ method, pattern, keys, handler });
}

const int = (v: string | null | undefined) => (v == null || v === '' ? undefined : Number.parseInt(v, 10));
const id = (params: Record<string, string>) => {
  const n = Number.parseInt(params.id, 10);
  if (!Number.isSafeInteger(n)) throw new ValidationError('Invalid id');
  return n;
};

// ---------- Desktop app ----------
/** What the desktop app (Electron) lets the UI do. Absent when running with `npm start`. */
export interface DesktopHost {
  version: string;
  platform: string;
  dataDir: string;
  /** Store the Trading 212 key in the system keychain (never the database) and use it from now on. */
  saveT212Key(key: string, secret: string): void;
  clearT212Key(): void;
  openDataFolder(): void;
  relaunch(): void;
  /** Ask for a folder with the system picker; null if cancelled. */
  pickFolder?(title: string): Promise<string | null>;
  /** Updates from the GitHub releases (installed app only). */
  updates?: {
    info(): unknown;
    check(): Promise<unknown>;
    install(): Promise<{ ok: true } | { ok: false; reason: string }>;
    setAuto(on: boolean): void;
    openManual(): void;
  };
  /** Touch ID on Macs that have it: unlock without typing the passcode. */
  touchId?: { available(): boolean; prompt(reason: string): Promise<boolean> };
  /** System notifications and opening at login. */
  notifications?: {
    supported(): boolean;
    /** Show a test notification now (ignores quiet hours). */
    test(): boolean;
    /** Check now, e.g. after the settings change. */
    run(): void;
    /** null when it can't be set (running from source rather than installed). */
    openAtLogin(): boolean | null;
    setOpenAtLogin(on: boolean): void;
  };
}
let desktop: DesktopHost | null = null;
// ---------- Passcode lock ----------
let lock: Lock | null = null;
/** The only calls that answer while the app is locked. */
const OPEN_WHILE_LOCKED = new Set(['GET /api/lock/status', 'POST /api/lock/unlock', 'POST /api/lock/touchid']);

/**
 * "Try with demo data": a browser that has started the demo gets the fictional household (server/demo.ts),
 * built in memory, so nothing about it reaches your file, your backups or Trading 212. The lock, appearance and
 * the desktop app stay your own; anything that would reach outside Coil, or that only makes sense for your own
 * data, is refused until you leave.
 */
const DEMO_COOKIE = 'coil_demo';
const ALWAYS_YOURS = /^\/api\/(lock|appearance|demo|desktop)(\/|$)/;
const NOT_IN_DEMO = [
  /^\/api\/backup(\/|$)/, /^\/api\/t212\/(key|sync|reset)$/, /^\/api\/accounts\/\d+\/sync$/,
  /^\/api\/notifications(\/|$)/, /^\/api\/devices$/, /^\/api\/captures\/keys(\/|$)/,
];
route('GET', '/api/lock/status', ({ db, session }) => {
  const p = getProfile(db);
  return {
    enabled: !!lock?.enabled, locked: !!lock && !lock.isUnlocked(session), length: lock?.length ?? null, wait: lock?.waitSeconds() ?? 0,
    idleMinutes: lock?.enabled ? lock.idleMinutes : null, idleChoices: IDLE_CHOICES,
    name: p.name, avatar: p.avatar, accent: getAppearance(db).accent, theme: getAppearance(db).theme,
    touchId: !!lock?.enabled && !!desktop?.touchId?.available(), desktop: !!desktop,
  };
});
route('POST', '/api/lock/unlock', ({ body, setCookie }) => {
  if (!lock?.enabled) return { ok: true };
  setCookie(sessionCookie(lock.unlock(body?.passcode)));
  return { ok: true };
});
route('POST', '/api/lock/touchid', async ({ db, setCookie }) => {
  if (!lock?.enabled) return { ok: true };
  if (!desktop?.touchId?.available()) throw new ValidationError('Touch ID is not available');
  const name = 'Coil';
  if (!(await desktop.touchId.prompt(`unlock ${name}`))) throw new ValidationError('Touch ID was cancelled');
  setCookie(sessionCookie(lock.startSession()));
  return { ok: true };
});
// Pings from the app while you use it (typing, clicking, scrolling), pushing the automatic lock back.
route('POST', '/api/lock/activity', ({ session }) => { lock?.touch(session); return { ok: true }; });
route('PUT', '/api/lock/idle', ({ body }) => {
  if (!lock) throw new ValidationError('The passcode lock is not available here');
  lock.setIdleMinutes(Number(body?.minutes));
  return { idleMinutes: lock.idleMinutes };
});
route('POST', '/api/lock/lock', ({ session, setCookie }) => { lock?.end(session); setCookie(clearCookie()); return { ok: true }; });
route('POST', '/api/lock/passcode', ({ body, setCookie }) => {
  if (!lock) throw new ValidationError('The passcode lock is not available here');
  setCookie(sessionCookie(lock.set(body?.passcode, body?.current)));
  return { ok: true };
});
route('POST', '/api/lock/remove', ({ body, setCookie }) => {
  if (!lock) return { ok: true };
  lock.remove(body?.current);
  setCookie(clearCookie());
  return { ok: true };
});

const needDesktop = () => { if (!desktop) throw new ValidationError('Only available in the desktop app'); return desktop; };

// ---------- Meta ----------
route('GET', '/api/meta', ({ db }) => ({
  desktop: desktop ? { version: desktop.version, platform: desktop.platform, dataDir: desktop.dataDir } : null,
  lockEnabled: !!lock?.enabled,
  lockIdleMinutes: lock?.enabled ? lock.idleMinutes : null,
  accountTypes: ACCOUNT_TYPES,
  presets: PRESETS.map((p) => ({ id: p.id, label: p.label, note: p.note })),
  months: monthsWithData(db),
  frequencies: FREQUENCIES,
  trading212: { configured: trading212Config() !== null },
  currentMonth: monthOf(todayIso()),
  today: todayIso(),
  settings: { rollforwardDays: Number(getSetting(db, 'rollforward_days', '5')) },
  payCategoryId: yourPay(db)?.category_id ?? null,
  appearance: getAppearance(db),
  profile: getProfile(db),
}));
route('PUT', '/api/appearance', ({ db, body }) => saveAppearance(db, body ?? {}));
route('PUT', '/api/profile', ({ db, body }) => saveProfile(db, body ?? {}));
route('PUT', '/api/profile/avatar', ({ db, body }) => { saveAvatar(db, body?.dataUrl ?? null); return { ok: true }; });

route('PUT', '/api/settings', ({ db, body }) => {
  if (body.rollforwardDays !== undefined) {
    const n = Number(body.rollforwardDays);
    if (!Number.isInteger(n) || n < 0 || n > 10) throw new ValidationError('Days must be between 0 and 10');
    setSetting(db, 'rollforward_days', String(n));
  }
  return { ok: true };
});

// ---------- Summary ----------
route('GET', '/api/spending', ({ db, query }) => {
  const month = query.get('month') || monthOf(todayIso());
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Invalid month');
  return monthSpending(db, month);
});

route('GET', '/api/summary', ({ db, query }) => {
  const month = query.get('month') || monthOf(todayIso());
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Invalid month');
  return monthSummary(db, month);
});

// ---------- Accounts ----------
route('GET', '/api/accounts', ({ db, query }) => listAccounts(db, { includeArchived: query.get('archived') === '1' }));
route('POST', '/api/accounts', ({ db, body }) => ({ id: createAccount(db, body) }));
route('PUT', '/api/accounts/:id', ({ db, params, body }) => { updateAccount(db, id(params), body); return { ok: true }; });
route('DELETE', '/api/accounts/:id', ({ db, params }) => { deleteAccount(db, id(params)); return { ok: true }; });

// ---------- Categories ----------
route('GET', '/api/categories', ({ db }) => listCategories(db));
route('POST', '/api/categories', ({ db, body }) => ({ id: createCategory(db, body) }));
route('PUT', '/api/categories/order', ({ db, body }) => { reorderCategories(db, body.ids); return { ok: true }; });
route('PUT', '/api/categories/:id', ({ db, params, body }) => { updateCategory(db, id(params), body); return { ok: true }; });
route('DELETE', '/api/categories/:id', ({ db, params, query }) => {
  deleteCategory(db, id(params), int(query.get('reassignTo')) ?? null);
  return { ok: true };
});

// ---------- Transactions ----------
/** The filters the transactions list understands, shared with the CSV export so it exports what the list shows. */
function transactionFilters(db: DB, query: URLSearchParams) {
  const month = query.get('month');
  const period = query.get('period') ?? '';
  // A budget's transactions: a saving budget's account, or any other budget's categories.
  const budgetId = query.get('budgetId') ? Number(query.get('budgetId')) : null;
  const budgetAcct = budgetId == null ? null : budgetAccount(db, budgetId);
  return {
    month: month && month !== 'all' ? month : undefined,
    from: query.get('from') || undefined,
    to: query.get('to') || undefined,
    accountId: int(query.get('accountId')) ?? budgetAcct ?? undefined,
    categoryId: int(query.get('categoryId')),
    categoryIds: budgetId != null && !budgetAcct ? budgetCategoryIds(db, budgetId) : undefined,
    kind: query.get('kind') || undefined,
    search: query.get('search') || undefined,
    merchant: query.get('merchant') || undefined,
    uncategorised: query.get('uncategorised') === '1',
    period: /^\d{4}-\d{2}$/.test(period) ? period : undefined,
    linked: (['bills', 'not-bills', 'debts'] as const).find((x) => x === query.get('linked')),
  };
}
route('GET', '/api/transactions', ({ db, query }) =>
  listTransactions(db, {
    ...transactionFilters(db, query),
    limit: query.get('limit') === 'all' ? 100000 : int(query.get('limit')),
    offset: int(query.get('offset')),
  }),
);
route('GET', '/api/transactions/:id', ({ db, params }) => {
  const t = getTransaction(db, id(params));
  if (!t) throw new ValidationError('Transaction not found');
  return { ...t, categoryWhy: whyCategory(db, id(params)) };
});
route('GET', '/api/transactions/:id/why', ({ db, params }) => whyCategory(db, id(params)));
route('POST', '/api/transactions', ({ db, body }) => {
  const input = body.postings ? body : simpleToPostings(body);
  // Entered by hand: whatever category it has is yours, even when Coil suggested it.
  return { id: createTransaction(db, { ...input, postings: input.postings.map((p: any) => ({ ...p, origin: BY_YOU })) }) };
});
route('PUT', '/api/transactions/:id', ({ db, params, body }) => {
  const raw = body.postings ? body : simpleToPostings(body);
  // Where a category came from is Coil's to record: an unchanged one keeps its origin, a changed one is yours.
  const input = { ...raw, postings: raw.postings.map(({ origin, ...p }: any) => p) };
  updateTransaction(db, id(params), input);
  return { ok: true };
});
route('DELETE', '/api/transactions/:id', ({ db, params }) => { deleteTransaction(db, id(params)); return { ok: true }; });
route('POST', '/api/transactions/:id/pictures', ({ db, params, body }) => addPicture(db, id(params), body));
route('GET', '/api/pictures/:id', ({ db, params }) => { const p = pictureData(db, id(params)); return { __raw: p.data, type: p.mime, inline: true }; });
route('DELETE', '/api/pictures/:id', ({ db, params }) => { deletePicture(db, id(params)); return { ok: true }; });
// ---------- Captures from your iPhone: Apple Pay and bank notifications (server/captures.ts, server/notifications.ts) ----------
// The Shortcut itself sends to POST /api/capture with its key (see the server below), not through these.
route('GET', '/api/captures', ({ db }) => listCaptures(db));
route('GET', '/api/captures/setup', ({ db }) => ({ keys: listKeys(db), cards: listCards(db), hosts: allowedHosts(db), lastTest: listCaptures(db, 1).lastTest,
  sources: sourceStatus(db), banks: BANKS.map(({ id, label, tested }) => ({ id, label, tested })), layouts: listLayouts(db) }));
route('PUT', '/api/captures/sources', ({ db, body }) => ({ sources: (setSource(db, body?.source, body?.on), sourceStatus(db)) }));
// How Coil would read a bank alert, without saving anything.
route('POST', '/api/captures/try', ({ db, body }) => tryNotice(db, body ?? {}));
route('GET', '/api/captures/failures', ({ db }) => ({ items: listFailures(db) }));
route('DELETE', '/api/captures/failures/:id', ({ db, params }) => { deleteFailure(db, params.id === 'all' ? 'all' : id(params)); return { ok: true }; });
route('DELETE', '/api/captures/layouts/:id', ({ db, params }) => { forgetLayout(db, id(params)); return { layouts: listLayouts(db) }; });
route('POST', '/api/captures/keys', ({ db, body }) => createKey(db, body?.label));
route('DELETE', '/api/captures/keys/:id', ({ db, params }) => { revokeKey(db, id(params)); return { ok: true }; });
route('PUT', '/api/captures/cards', ({ db, body }) => { mapCard(db, body?.card, body?.accountId); return { cards: listCards(db) }; });
route('DELETE', '/api/captures/cards/:card', ({ db, params }) => { unmapCard(db, params.card); return { cards: listCards(db) }; });
route('GET', '/api/captures/review', ({ db }) => ({
  // A capture waiting on 'match' comes with the statement rows it could be, side by side.
  // One waiting on 'seen' comes with the captures (Apple Pay, a bank alert) that might already count it.
  captures: listCaptures(db, 200).items.filter((c) => c.state === 'review').map((c) => (c.needs.includes('match') ? { ...c, matches: captureMatches(db, c.id) }
    : c.needs.includes('seen') ? { ...c, sightings: sightingMatches(db, c.id) } : c)),
  statement: statementReview(db),
}));
// A capture that arrived after its statement: it's this row (transactionId), or a different purchase (null).
route('POST', '/api/captures/:id/match', ({ db, params, body }) => matchCapture(db, id(params), body?.transactionId == null ? null : Number(body.transactionId)));
// A capture that looked like one sent twice: the same purchase, or a second one.
// A capture another capture might already count: it's that payment (captureId), or a different one (null).
route('POST', '/api/captures/:id/sighting', ({ db, params, body }) => matchSighting(db, id(params), body?.captureId == null ? null : Number(body.captureId)));
route('POST', '/api/captures/:id/duplicate', ({ db, params, body }) => settleDuplicate(db, id(params), body?.same === true));
route('POST', '/api/captures/:id/later', ({ db, params }) => { reviewLater(db, { captureId: id(params) }); return { ok: true }; });
route('POST', '/api/captures/statement/:id/later', ({ db, params }) => { reviewLater(db, { skippedId: id(params) }); return { ok: true }; });
// The match behind a confirmed purchase, and "Not the same purchase", which splits it back into two.
route('GET', '/api/transactions/:id/match', ({ db, params }) => ({ match: matchOf(db, id(params)), seenBy: seenByOf(db, id(params)) }));
route('POST', '/api/transactions/:id/unmatch', ({ db, params }) => unmatch(db, id(params)));
route('GET', '/api/captures/:id', ({ db, params }) => captureView(db, id(params)));
route('POST', '/api/captures/:id/complete', ({ db, params, body }) => completeCapture(db, id(params), body ?? {}));
route('POST', '/api/captures/:id/dismiss', ({ db, params }) => { dismissCapture(db, id(params)); return { ok: true }; });
// A statement row set aside on import: it's this capture, or (captureId null) a different purchase, added on its own.
route('POST', '/api/captures/statement/:id', ({ db, params, body }) => {
  const captureId = body?.captureId == null ? null : Number(body.captureId);
  const r = settleStatementRow(db, id(params), captureId);
  if (r.kept === 'linked') return r;
  const s = db.prepare('SELECT * FROM import_skipped WHERE id = ?').get(id(params)) as any;
  const kind = s.amount < 0 ? 'expense' : 'income';
  const guess = categorise(db, loadRules(db), { accountId: s.account_id, description: s.description, amount: s.amount, date: s.date }, { only: kind });
  return { kept: 'separate', transactionId: restoreSkipped(db, id(params), { kind, categoryId: guess.categoryId, origin: guess.origin }) };
});
route('PUT', '/api/transactions/:id/owed', ({ db, params, body }) => { setOwed(db, id(params), body.people ?? []); return { ok: true }; });
route('GET', '/api/owed', ({ db }) => ({ items: outstandingOwed(db) }));
route('GET', '/api/owed/:id/payments-in', ({ db, params }) => ({ items: paymentsInFor(db, id(params)) }));
route('POST', '/api/owed/:id/link', ({ db, params, body }) => { linkPayback(db, id(params), Number(body.transactionId)); return { ok: true }; });
route('GET', '/api/refund-candidates', ({ db, query }) => ({ items: refundCandidates(db, { date: query.get('date') ?? '', amount: query.get('amount') ? Number(query.get('amount')) : null, search: query.get('search') ?? '', excludeId: query.get('excludeId') ? Number(query.get('excludeId')) : null }) }));
// Money back: money in paying someone's share back ({ owedId }) or refunding purchases ({ purchaseIds }, or one purchaseId).
route('POST', '/api/transactions/:id/money-back', ({ db, params, body }) => {
  if (body.owedId != null) linkPayback(db, Number(body.owedId), id(params));
  else linkRefunds(db, id(params), Array.isArray(body.purchaseIds) ? body.purchaseIds : [body.purchaseId]);
  return { ok: true };
});
route('DELETE', '/api/transactions/:id/money-back', ({ db, params }) => { unlinkMoneyBack(db, id(params)); return { ok: true }; });
route('POST', '/api/owed/:id/forgive', ({ db, params, body }) => { forgiveOwed(db, id(params), body.forgive !== false); return { ok: true }; });
route('POST', '/api/transactions/bulk-categorise', ({ db, body }) => {
  if (!Array.isArray(body.ids)) throw new ValidationError('ids required');
  bulkCategorise(db, body.ids.map(Number), body.categoryId ?? null);
  return { ok: true };
});
route('POST', '/api/transactions/skip-category', ({ db, body }) => {
  if (!Array.isArray(body.ids)) throw new ValidationError('ids required');
  skipCategory(db, body.ids.map(Number), body.skip !== false);
  return { ok: true };
});
route('POST', '/api/transactions/bulk-delete', ({ db, body }) => {
  if (!Array.isArray(body.ids)) throw new ValidationError('ids required');
  for (const t of body.ids) deleteTransaction(db, Number(t));
  return { ok: true };
});
route('POST', '/api/transactions/merge-transfer', ({ db, body }) => ({ id: mergeIntoTransfer(db, Number(body.outId), Number(body.inId)) }));

route('GET', '/api/export/transactions.csv', ({ db, query }) => {
  const { items } = listTransactions(db, { ...transactionFilters(db, query), limit: 1000000 });
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [['Date', 'Counts towards', 'Description', 'Type', 'Account', 'Category', 'Amount', 'Notes'].join(',')];
  for (const t of items) {
    for (const p of t.postings) {
      lines.push([t.date, t.period, t.description, t.kind, p.accountName, p.categoryName ?? '', (p.amount / 100).toFixed(2), t.notes ?? ''].map(esc).join(','));
    }
  }
  return { __raw: lines.join('\n') + '\n', type: 'text/csv; charset=utf-8', filename: 'transactions.csv' };
});

// ---------- Rules ----------
route('GET', '/api/rules', ({ db }) => listRules(db));
route('GET', '/api/rules/suggestions', ({ db }) => suggestRules(db));
/** A category for a description you're typing: your rules, then last time, then the built-in merchant list. */
route('GET', '/api/categorise/suggest', ({ db, query }) => {
  const description = (query.get('description') ?? '').trim();
  const amount = Number(query.get('amount')) || -1;
  const accountId = int(query.get('accountId'));
  if (description.length < 2) return { categoryId: null, source: 'none' };
  if (accountId) {
    const s = categorise(db, loadRules(db), { accountId, description, amount }, { only: 'category' });
    if (s.categoryId) return s.source === 'smart' ? { categoryId: s.categoryId, kind: s.kind, source: 'smart', matched: s.smartMatch } : { categoryId: s.categoryId, kind: s.kind, source: s.source };
    return { categoryId: null, source: 'none' };
  }
  const smart = smartCategory(db, description, amount);
  return smart ? { categoryId: smart.categoryId, kind: smart.kind, source: 'smart', matched: smart.matched } : { categoryId: null, source: 'none' };
});
route('POST', '/api/rules/bulk', ({ db, body }) => {
  const runs: number[] = [];
  return { ...createRules(db, body?.items, body?.fillIn !== false, (r) => runs.push(r)), runs };
});
// With `past` ({ from, to, exclude, include }) a rule also changes the past transactions you ticked, as one run.
route('POST', '/api/rules', ({ db, body }) => saveRule(db, null, body ?? {}));
route('PUT', '/api/rules/:id', ({ db, params, body }) => ({ ok: true, ...saveRule(db, id(params), body ?? {}) }));
route('POST', '/api/rules/preview', ({ db, body }) => previewPast(db, body ?? {}, body?.past ?? null));
route('GET', '/api/rules/:id/runs', ({ db, params }) => ruleRuns(db, id(params)));
route('POST', '/api/rules/runs/:id/undo', ({ db, params }) => undoRun(db, id(params)));
route('POST', '/api/rules/test', ({ db, body }) => testRules(db, body?.description, body?.accountId ?? null));
route('DELETE', '/api/rules/:id', ({ db, params }) => { deleteRule(db, id(params)); return { ok: true }; });

// ---------- Import ----------
route('POST', '/api/import/preview', ({ db, body }) => previewImport(db, body));
route('POST', '/api/import/commit', ({ db, body }) => {
  const out = commitImport(db, body);
  // A statement read from a PDF or screenshot keeps its original with the import.
  if (Number.isInteger(body?.documentId)) linkDocument(db, body.documentId, { importId: out.batchId });
  return out;
});

// ---------- Receipts, screenshots and PDF statements read on this Mac (server/reader) ----------
route('POST', '/api/read', ({ db, body }) => readDocument(db, body ?? {}, todayIso()));
route('GET', '/api/documents/:id', ({ db, params }) => { const d = documentData(db, id(params)); return { __raw: d.data, type: d.mime, inline: true }; });
route('GET', '/api/receipts/matches', ({ db, query }) => receiptMatches(db, Number(query.get('amount')), query.get('date') ?? ''));
route('POST', '/api/documents/:id/receipt', ({ db, params, body }) => saveReceipt(db, id(params), body ?? {}));

// ---------- Bills, subscriptions, savings and income ----------
route('GET', '/api/recurring', ({ db }) => listRecurring(db));
route('POST', '/api/recurring', ({ db, body }) => ({ id: createRecurring(db, body) }));
route('PUT', '/api/recurring/:id', ({ db, params, body }) => { updateRecurring(db, id(params), body); return { ok: true }; });
route('PUT', '/api/recurring/:id/review', ({ db, params, body }) => { reviewRecurring(db, id(params), body ?? {}); return { ok: true }; });
route('DELETE', '/api/recurring/:id', ({ db, params }) => { deleteRecurring(db, id(params)); return { ok: true }; });
route('POST', '/api/recurring/:id/payment', ({ db, params, body }) => { setPayment(db, id(params), body); return { ok: true }; });
route('PUT', '/api/recurring/:id/shares', ({ db, params, body }) => saveShares(db, id(params), body?.shares ?? []));
route('GET', '/api/recurring/suggestions', ({ db }) => suggestRecurring(db));
route('POST', '/api/recurring/suggestions/dismiss', ({ db, body }) => {
  // A suggestion found under several descriptions is dismissed under each, so none of them comes back.
  const keys = Array.isArray((body as any)?.keys) ? (body as any).keys : [(body as any)?.key];
  for (const k of keys) dismissSuggestion(db, k);
  return { ok: true };
});
// One subscription under several descriptions (docs/specs/subscriptions.md).
route('GET', '/api/recurring/merges', ({ db }) => mergeSuggestions(db));
route('POST', '/api/recurring/merges/preview', ({ db, body }) => previewMerge(db, body ?? {}));
route('POST', '/api/recurring/merges', ({ db, body }) => mergeRecurring(db, body ?? {}));
route('POST', '/api/recurring/merges/:id/undo', ({ db, params }) => undoMerge(db, id(params)));
route('POST', '/api/recurring/merges/dismiss', ({ db, body }) => { dismissMerge(db, (body as any)?.a, (body as any)?.b); return { ok: true }; });
route('GET', '/api/upcoming', ({ db, query }) => {
  const today = todayIso();
  const month = query.get('month');
  if (month) {
    // Everything due in a calendar month (paid or not), plus anything still overdue from before it.
    if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Invalid month');
    const start = `${month}-01`;
    const end = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
    return occurrences(db, addDays(start, -STILL_TO_PAY_DAYS), end).filter((o) => o.dueDate >= start || o.status === 'overdue' || o.status === 'due');
  }
  const days = Math.min(Number(query.get('days') ?? 45), 400);
  // Include recent unpaid items so overdue ones stay visible.
  return occurrences(db, addDays(today, -STILL_TO_PAY_DAYS), addDays(today, days))
    .filter((o) => o.dueDate >= today || o.status === 'overdue' || o.status === 'due');
});
route('GET', '/api/plan', ({ db, query }) => {
  const month = query.get('month') || monthOf(todayIso());
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Invalid month');
  return monthPlan(db, month);
});

// ---------- Budgets ----------
route('GET', '/api/budgets', ({ db, query }) => {
  const month = query.get('month') || monthOf(todayIso());
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Invalid month');
  return listBudgets(db, month);
});
route('GET', '/api/budgets/suggestions', ({ db }) => suggestBudgets(db));
route('GET', '/api/budgets/guide', ({ db, query }) => budgetGuide(db, query.get('month') || monthOf(todayIso())));
route('PUT', '/api/budgets/guide', ({ db, body }) => { updateGuide(db, body); return { ok: true }; });
route('POST', '/api/budgets', ({ db, body }) => ({ id: createBudget(db, body) }));
route('POST', '/api/budgets/order', ({ db, body }) => { reorderBudgets(db, (body.ids ?? []).map(Number)); return { ok: true }; });
route('PUT', '/api/budgets/:id', ({ db, params, body }) => { updateBudget(db, id(params), body); return { ok: true }; });
route('DELETE', '/api/budgets/:id', ({ db, params }) => { deleteBudget(db, id(params)); return { ok: true }; });
// Cover overspending, one month at a time (server/covers.ts).
const coverMonth = (query: URLSearchParams, body?: any) => String(body?.month ?? query.get('month') ?? monthOf(todayIso()));
route('GET', '/api/budgets/:id/cover', ({ db, params, query }) => coverOptions(db, id(params), coverMonth(query)));
route('POST', '/api/budgets/:id/cover/preview', ({ db, params, query, body }) => previewCover(db, id(params), coverMonth(query, body), body?.parts));
route('POST', '/api/budgets/:id/cover', ({ db, params, query, body }) => coverOverspend(db, { budgetId: id(params), month: coverMonth(query, body), parts: body?.parts }));
route('GET', '/api/budgets/:id/covers', ({ db, params, query }) => coverHistory(db, id(params), coverMonth(query)));
route('POST', '/api/budgets/covers/:id/undo', ({ db, params }) => undoCover(db, id(params)));

// ---------- Debts ----------
route('GET', '/api/debts', ({ db }) => ({ ...listDebts(db), types: DEBT_TYPES }));
route('GET', '/api/debts/plan', ({ db, query }) => debtPlan(db, query.get('monthly') ? Number(query.get('monthly')) : null));
route('PUT', '/api/debts/plan', ({ db, body }) => { saveDebtPlan(db, body); return { ok: true }; });
route('POST', '/api/debts', ({ db, body }) => ({ id: createDebt(db, body) }));
route('GET', '/api/debts/:id/candidates', ({ db, params, query }) => linkCandidates(db, id(params), query.get('search') ?? ''));
route('POST', '/api/debts/:id/link', ({ db, params, body }) => { linkToDebt(db, id(params), body?.transactionIds, { takeOff: body?.takeOff }); return { ok: true }; });
route('GET', '/api/debts/timeline', ({ db }) => debtTimeline(db));
route('POST', '/api/debts/:id/archive', ({ db, params }) => { archiveDebt(db, id(params)); return { ok: true }; });
route('GET', '/api/accounts/late', ({ db }) => allLateArrivals(db));
route('GET', '/api/accounts/checkins', ({ db }) => balanceCheckins(db));
route('POST', '/api/accounts/:id/checkin', ({ db, params, body }) => confirmBalance(db, id(params), body ?? {}));
route('POST', '/api/accounts/:id/checkin/later', ({ db, params }) => { snoozeCheckin(db, id(params)); return { ok: true }; });
route('POST', '/api/debts/:id/outside', ({ db, params, body }) => ({ id: recordOutsideRepayment(db, id(params), body ?? {}) }));
route('PUT', '/api/outside-repayments/:id', ({ db, params, body }) => { updateOutsideRepayment(db, id(params), body ?? {}); return { ok: true }; });
route('POST', '/api/debts/:id/review', ({ db, params, body }) => { reviewRepayments(db, id(params), body?.postingIds, !!body?.apply); return { ok: true }; });
route('PUT', '/api/debts/:id', ({ db, params, body }) => { saveDebt(db, id(params), body); return { ok: true }; });
route('DELETE', '/api/debts/:id', ({ db, params }) => { deleteDebtDetails(db, id(params)); return { ok: true }; });
route('POST', '/api/debts/:id/repayment', ({ db, params }) => ({ id: addRepaymentToBills(db, id(params)) }));

// ---------- Investments ----------
route('GET', '/api/accounts/:id/valuations', ({ db, params }) => investmentHistory(db, id(params)));
route('POST', '/api/accounts/:id/valuations', ({ db, params, body }) => {
  setValuation(db, id(params), body.date ?? todayIso(), body.value);
  return { ok: true };
});
route('DELETE', '/api/accounts/:id/valuations/:date', ({ db, params }) => { deleteValuation(db, id(params), params.date); return { ok: true }; });
route('POST', '/api/accounts/:id/sync', async ({ db, params }) => {
  const r = await syncTrading212Full(db, id(params), trading212Config());
  const failed = r.steps.filter((s) => s.status !== 'ok');
  return { ok: true, value: r.value, failed: failed.map((f) => f.key) };
});
// Read-only Trading 212 copy: status, and "Sync now" (runs in the background; poll status).
route('GET', '/api/payday', ({ db, query }) => payday(db, query.get('cycle')));
route('GET', '/api/payday/status', ({ db }) => paydayStatus(db));
route('GET', '/api/payday/logs', ({ db }) => paydayLogs(db));
route('POST', '/api/payday/check', ({ db, body }) => { setCheck(db, body?.cycle, body?.key, body?.done !== false); return { ok: true }; });
route('POST', '/api/payday/budgets', ({ db, body }) => { setPaydayBudgets(db, body?.cycle, body?.limits); return { ok: true }; });
route('POST', '/api/payday/complete', ({ db, body }) => completePayday(db, body?.cycle));
route('POST', '/api/payday/reopen', ({ db, body }) => { reopenPayday(db, body?.cycle); return { ok: true }; });
route('POST', '/api/payday/items', ({ db, body }) => ({ id: addPaydayItem(db, body?.text) }));
route('DELETE', '/api/payday/items/:id', ({ db, params }) => { deletePaydayItem(db, id(params)); return { ok: true }; });
route('GET', '/api/investing', ({ db, query }) => portfolio(db, int(query.get('account')) ?? undefined));
route('GET', '/api/investing/accounts', ({ db }) => investmentAccounts(db));
route('GET', '/api/accounts/:id/put-in', ({ db, params }) => ({ entries: listMoneyPutIn(db, id(params)), openingChoice: needsOpeningChoice(db, id(params)) }));
route('POST', '/api/accounts/:id/put-in', ({ db, params, body }) => ({ id: addMoneyPutIn(db, id(params), body ?? {}) }));
route('PUT', '/api/accounts/:id/put-in/:tx', ({ db, params, body }) => { updateMoneyPutIn(db, id(params), Number(params.tx), body ?? {}); return { ok: true }; });
route('DELETE', '/api/accounts/:id/put-in/:tx', ({ db, params }) => { deleteMoneyPutIn(db, id(params), Number(params.tx)); return { ok: true }; });
route('POST', '/api/accounts/:id/opening-is-value', ({ db, params }) => { openingIsValue(db, id(params)); return { ok: true }; });
route('POST', '/api/accounts/:id/opening-is-put-in', ({ db, params }) => { openingIsPutIn(db, id(params)); return { ok: true }; });
route('GET', '/api/investing/holding/:ticker', ({ db, params }) => holdingDetail(db, params.ticker));
route('POST', '/api/t212/key', ({ db, body }) => {
  const host = needDesktop();
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  const secret = typeof body?.secret === 'string' ? body.secret.trim() : '';
  if (!key || !secret) throw new ValidationError('Enter both the API key and the secret');
  if (key.length > 400 || secret.length > 400 || /\s/.test(key + secret)) throw new ValidationError("That doesn't look like a Trading 212 key");
  host.saveT212Key(key, secret);
  const config = trading212Config();
  let started = false;
  if (config && syncedAccounts(db).length) { try { startSync(db, config); started = true; } catch { /* already running */ } }
  return { configured: config !== null, started };
});
route('DELETE', '/api/t212/key', () => { needDesktop().clearT212Key(); return { configured: trading212Config() !== null }; });
route('POST', '/api/desktop/open-data', () => { needDesktop().openDataFolder(); return { ok: true }; });
route('GET', '/api/desktop/update', () => {
  const u = desktop?.updates;
  return u ? { supported: true, ...(u.info() as object) } : { supported: false, version: desktop?.version ?? null };
});
route('POST', '/api/desktop/update/check', async () => {
  const u = desktop?.updates;
  if (!u) throw new ValidationError('Updates work in the desktop app');
  return { supported: true, ...((await u.check()) as object) };
});
route('POST', '/api/desktop/update/install', async () => {
  const u = desktop?.updates;
  if (!u) throw new ValidationError('Updates work in the desktop app');
  const r = await u.install();
  if (!r.ok) throw new ValidationError(r.reason);
  return { ok: true };
});
route('POST', '/api/desktop/update/open', () => { desktop?.updates?.openManual(); return { ok: true }; });
route('PUT', '/api/desktop/update/auto', ({ body }) => {
  const u = desktop?.updates;
  if (!u) throw new ValidationError('Updates work in the desktop app');
  u.setAuto(body?.on !== false);
  return { supported: true, ...(u.info() as object) };
});
// ---------- Can I afford it? ----------
// Your figures are read once and reused for a few seconds, so the forecast updates as you type.
const affordCache = new WeakMap<DB, { at: number; ctx: AffordContext }>();
function affordContext(db: DB): AffordContext {
  const hit = affordCache.get(db);
  if (hit && Date.now() - hit.at < 10_000 && hit.ctx.today === todayIso()) return hit.ctx;
  const ctx = loadContext(db);
  affordCache.set(db, { at: Date.now(), ctx });
  return ctx;
}
route('GET', '/api/card-payments/doubled', ({ db }) => findDoubledPayments(db));
route('POST', '/api/card-payments/merge', ({ db, body }) => { mergeDoubledPayment(db, Number(body?.keepId), Number(body?.dropId)); return { ok: true }; });
route('GET', '/api/afford/context', ({ db }) => {
  affordCache.delete(db);
  const c = affordContext(db);
  return {
    today: c.today, accounts: c.accounts, cards: c.cards.map(({ repayments, ...x }) => x), goals: c.goals,
    pay: c.pay, everyday: c.everyday, savingPerMonth: c.savingPerMonth, missing: c.missing,
    firstPayday: c.events.find((e) => e.isPay)?.date ?? null,
  };
});
route('POST', '/api/afford/simulate', ({ db, body }) => simulatePurchase(affordContext(db), validateInput(body)));
route('GET', '/api/afford/plans', ({ db }) => listPlans(db));
route('GET', '/api/afford/plans/:id', ({ db, params }) => getPlan(db, id(params)));
route('POST', '/api/afford/plans', ({ db, body }) => ({ id: createPlan(db, body) }));
route('PUT', '/api/afford/plans/:id', ({ db, params, body }) => { updatePlan(db, id(params), body); return getPlan(db, id(params)); });
route('PUT', '/api/afford/plans/:id/status', ({ db, params, body }) => { setPlanStatus(db, id(params), body?.status); return getPlan(db, id(params)); });
route('DELETE', '/api/afford/plans/:id', ({ db, params }) => { deletePlan(db, id(params)); return { ok: true }; });
route('POST', '/api/afford/plans/:id/confirm', ({ db, params, body }) => { const r = confirmPurchase(db, id(params), body ?? {}); affordCache.delete(db); return r; });

// ---------- Other devices: addresses Coil answers on besides this computer ----------
route('GET', '/api/devices', ({ db }) => ({ hosts: allowedHosts(db) }));
route('PUT', '/api/devices', ({ db, body }) => ({ hosts: setAllowedHosts(db, body?.hosts) }));

// ---------- Notifications inbox (Overview's bell) ----------
route('GET', '/api/inbox', ({ db }) => inbox(db));
route('POST', '/api/inbox/read', ({ db, body }) => { markRead(db, Array.isArray(body?.ids) ? body.ids.map(Number) : undefined); return { ok: true }; });
route('DELETE', '/api/inbox/:id', ({ db, params }) => { deleteFromInbox(db, params.id === 'all' ? 'all' : id(params)); return { ok: true }; });

// ---------- Notifications (desktop app) ----------
const notifyState = (db: Parameters<typeof notifySettings>[0]) => {
  const n = desktop?.notifications;
  return { supported: !!n?.supported(), platform: desktop?.platform ?? null, openAtLogin: n ? n.openAtLogin() : null, settings: notifySettings(db) };
};
route('GET', '/api/notifications', ({ db }) => notifyState(db));
route('PUT', '/api/notifications', ({ db, body }) => {
  const { openAtLogin, ...rest } = (body ?? {}) as Record<string, unknown>;
  updateNotifySettings(db, rest);
  if (typeof openAtLogin === 'boolean') {
    if (!desktop?.notifications) throw new ValidationError('Opening at login works in the desktop app');
    try { desktop.notifications.setOpenAtLogin(openAtLogin); } catch (e: any) { throw new ValidationError(e?.message ?? "Couldn't change that"); }
  }
  desktop?.notifications?.run();
  return notifyState(db);
});
route('POST', '/api/notifications/test', () => {
  const n = desktop?.notifications;
  if (!n?.supported()) throw new ValidationError('Notifications work in the desktop app');
  if (!n.test()) throw new ValidationError("The notification couldn't be shown. Check that Coil is allowed to send notifications in your system settings.");
  return { ok: true };
});
route('POST', '/api/desktop/relaunch', () => { const host = needDesktop(); setTimeout(() => host.relaunch(), 150); return { ok: true }; });
route('GET', '/api/t212/status', ({ db }) => syncStatus(db, trading212Config()));
route('POST', '/api/t212/sync', ({ db, body }) => { startSync(db, trading212Config(), {}, { force: body?.force === true }); return { ok: true }; });
// Trading 212's CSV export, alongside the sync (server/t212csv.ts).
route('POST', '/api/t212/csv/preview', ({ db, body }) => previewT212Csv(db, Number(body?.accountId), String(body?.csv ?? '')));
route('POST', '/api/t212/csv/commit', ({ db, body }) => commitT212Csv(db, Number(body?.accountId), String(body?.csv ?? ''), typeof body?.filename === 'string' ? body.filename : null));
route('GET', '/api/t212/csv/imports', ({ db, query }) => listT212CsvImports(db, Number(query.get('accountId'))));
route('DELETE', '/api/t212/csv/imports/:id', ({ db, params }) => { undoT212Csv(db, id(params)); return { ok: true }; });
route('GET', '/api/pay-cycle', ({ db }) => payCycle(db));
route('GET', '/api/free-to-spend', ({ db }) => freeToSpend(db));
route('GET', '/api/freshness', ({ db }) => freshness(db));
route('GET', '/api/setup', ({ db }) => setupStatus(db));
route('PUT', '/api/setup', ({ db, body }) => setupStep(db, body));
route('GET', '/api/setup/payday', ({ db, query }) => payPreview(db, query.get('schedule') === 'fixed' ? 'fixed' : 'last_working_day', Number(query.get('day') ?? 1)));
route('GET', '/api/isa', ({ db }) => isaAllowanceSummary(db));
route('GET', '/api/savings-interest', ({ db }) => savingsInterest(db));
route('PUT', '/api/savings-interest', ({ db, body }) => { setTaxBand(db, String(body.band)); return savingsInterest(db); });
route('GET', '/api/isa/details', ({ db }) => isaStatus(db));
route('PUT', '/api/isa/flexible', ({ db, body }) => { setFlexibleIsa(db, Number(body?.accountId), body?.on === true); return isaStatus(db); });
route('POST', '/api/isa/earlier-year', ({ db, body }) => {
  if (typeof body?.reference !== 'string' || !body.reference) throw new ValidationError('Which transfer?');
  setEarlierYearTransfer(db, body.reference, body.on === true);
  return isaStatus(db);
});
route('GET', '/api/investing/performance', ({ db }) => performance(db));
route('GET', '/api/imports', ({ db }) => listImports(db));
const rng = (q: URLSearchParams, a = 'from', b = 'to') => ({ from: q.get(a) ?? '', to: q.get(b) ?? '' });
route('GET', '/api/reports/trends', ({ db, query }) => trends(db, Number(query.get('months') ?? 12)));
route('GET', '/api/reports/merchants', ({ db, query }) => merchants(db, rng(query)));
route('GET', '/api/reports/explore', ({ db, query }) => explore(db, { ...rng(query), categoryId: int(query.get('categoryId')) ?? null, search: query.get('search') ?? '', kind: query.get('kind') === 'income' ? 'income' : 'expense' }));
route('GET', '/api/reports/spending', ({ db, query }) => spendingExplorer(db, { ...rng(query), categoryId: int(query.get('categoryId')) ?? null, merchant: query.get('merchant') || null, search: query.get('search') || null }));
route('GET', '/api/reports/flow', ({ db, query }) => moneyFlow(db, rng(query)));
route('GET', '/api/reports/cutback', ({ db }) => cutBack(db));
route('GET', '/api/reports/habits', ({ db, query }) => habits(db, rng(query)));
route('GET', '/api/reports/budgets', ({ db }) => budgetRecord(db));
route('GET', '/api/reports/cashflow', ({ db, query }) => cashFlow(db, Number(query.get('months') ?? 12)));
route('GET', '/api/reports/week', ({ db, query }) => weekly(db, query.get('week')));
route('GET', '/api/score', ({ db, query }) => weekScores(db, { week: query.get('week'), weeks: query.get('weeks') ? Number(query.get('weeks')) : undefined }));
route('GET', '/api/reports/compare2', ({ db, query }) => compareDrivers(db, rng(query, 'aFrom', 'aTo'), rng(query, 'bFrom', 'bTo')));
route('GET', '/api/reports/compare', ({ db, query }) => compare(db, rng(query, 'aFrom', 'aTo'), rng(query, 'bFrom', 'bTo')));
route('GET', '/api/reports/networth', ({ db, query }) => netWorthHistory(db, Number(query.get('months') ?? 24)));
route('GET', '/api/reports/year', ({ db, query }) => yearReview(db, query.get('kind') === 'tax' ? 'tax' : 'calendar', Number(query.get('year'))));
route('GET', '/api/reports/years', ({ db }) => reportYears(db));
// ---------- Unallocated ----------
route('GET', '/api/unallocated', ({ db }) => unallocated(db));
route('PUT', '/api/unallocated/keep', ({ db, body }) => { setKeepAtLeast(db, body?.amount); return unallocated(db); });
route('POST', '/api/unallocated/assign', ({ db, body }) => ({ ...assignToBudget(db, Number(body?.budgetId), Number(body?.amount)), now: unallocated(db) }));
route('POST', '/api/unallocated/move', ({ db, body }) => ({ ...recordMove(db, { goalId: body?.goalId ?? undefined, accountId: body?.accountId ?? undefined, fromAccountId: Number(body?.fromAccountId), amount: Number(body?.amount), date: body?.date }), now: unallocated(db) }));

route('GET', '/api/goals', ({ db, query }) => listGoals(db, undefined, { includeArchived: query.get('archived') === '1' }));
route('POST', '/api/goals', ({ db, body }) => ({ id: createGoal(db, body) }));
route('PUT', '/api/goals/order', ({ db, body }) => { reorderGoals(db, body?.ids); return { ok: true }; });
route('PUT', '/api/goals/:id', ({ db, params, body }) => {
  if (body && Object.keys(body).length === 1 && 'archived' in body) archiveGoal(db, id(params), !!body.archived);
  else updateGoal(db, id(params), body);
  return { ok: true };
});
route('DELETE', '/api/goals/:id', ({ db, params }) => { deleteGoal(db, id(params)); return { ok: true }; });
route('GET', '/api/goals/:id/moves', ({ db, params }) => goalMoves(db, id(params)));
route('POST', '/api/goals/:id/move', ({ db, params, body }) => { moveMoney(db, id(params), body ?? {}); return { ok: true }; });
route('GET', '/api/skipped', ({ db }) => listSkipped(db));
route('POST', '/api/skipped/:id/restore', ({ db, params, body }) => ({ id: restoreSkipped(db, id(params), { kind: body?.kind, categoryId: body?.categoryId, transferAccountId: body?.transferAccountId }) }));
route('DELETE', '/api/skipped/:id', ({ db, params }) => { dismissSkipped(db, id(params)); return { ok: true }; });
route('DELETE', '/api/imports/:id', ({ db, params }) => { undoImport(db, id(params)); return { ok: true }; });

// ---------- Backup ----------
export function createApp(db: DB, opts: {
  staticDir?: string; backupDir: string; dbFile?: string; desktop?: DesktopHost; lockFile?: string;
  /** The address the server listens on, for the checks that keep other websites out. */
  host?: string;
}) {
  desktop = opts.desktop ?? null;
  // The passcode (if any) lives next to the database, not in it.
  const lockFile = opts.lockFile ?? (opts.dbFile && opts.dbFile !== ':memory:' ? path.join(path.dirname(opts.dbFile), 'lock.json') : null);
  lock = lockFile ? new Lock(lockFile) : null;
  route('POST', '/api/backup', () => backupAndCopy(db, opts.backupDir));
  // A copy of each backup in a folder of your choice, e.g. iCloud Drive (which uploads it).
  const copyInfo = () => {
    const icloud = iCloudDrive();
    return { folder: copyFolder(db), last: lastCopy(db), icloud: icloud ? path.join(icloud, ICLOUD_SUBFOLDER) : null, canPick: !!desktop?.pickFolder };
  };
  route('GET', '/api/backup/copy', copyInfo);
  route('PUT', '/api/backup/copy', ({ body }) => {
    const folder = body?.folder;
    if (folder !== null && typeof folder !== 'string') throw new ValidationError('folder must be a path or null');
    setCopyFolder(db, opts.backupDir, folder);
    return copyInfo();
  });
  route('POST', '/api/backup/copy/pick', async () => {
    const pick = needDesktop().pickFolder;
    if (!pick) throw new ValidationError('Choosing a folder works in the desktop app');
    const folder = await pick('Choose where to keep a copy of your backups');
    if (folder) setCopyFolder(db, opts.backupDir, folder);
    return { cancelled: !folder, ...copyInfo() };
  });
  // Clear everything synced from Trading 212 (after a backup) and download it again with the current key.
  route('POST', '/api/t212/reset', () => {
    const accountId = syncedAccounts(db)[0];
    if (!accountId) throw new ValidationError('No account is set to sync with Trading 212.');
    const file = backup(db, opts.backupDir);
    const removed = resetTrading212(db, accountId);
    let started = false;
    const config = trading212Config();
    if (config) { try { startSync(db, config); started = true; } catch { /* already running: the next sync picks it up */ } }
    return { backup: path.basename(file), removed, started };
  });
  route('GET', '/api/health', ({ db }) => healthChecks(db));
  // Download a copy of everything (a consistent snapshot, safe while the app is running).
  route('GET', '/api/backup/download', () => {
    const file = backup(db, opts.backupDir);
    const stamp = new Date().toISOString().slice(0, 10);
    return { __raw: fs.readFileSync(file), type: 'application/vnd.sqlite3', filename: `finance-backup-${stamp}.db` };
  });
  // Restore: check the file, stage it next to the database, and swap it in on the next start.
  route('POST', '/api/backup/restore', ({ body }) => {
    if (!opts.dbFile) throw new ValidationError('Restore is not available here');
    if (typeof body?.data !== 'string') throw new ValidationError('Choose a backup file');
    const buf = Buffer.from(body.data, 'base64');
    if (buf.subarray(0, 16).toString('latin1') !== 'SQLite format 3\u0000') throw new ValidationError("That isn't a backup from this app");
    const staged = `${opts.dbFile}.restore`;
    fs.writeFileSync(staged, buf);
    try {
      const check = new DatabaseSync(staged, { readOnly: true });
      const v = (check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      const ok = check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('accounts','transactions','postings','categories')").get() as { n: number };
      const counts = { transactions: (check.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n, accounts: (check.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n };
      check.close();
      if (ok.n !== 4) throw new ValidationError("That file doesn't look like a backup from this app");
      if (v > MIGRATIONS.length) throw new ValidationError('That backup is from a newer version of the app');
      return { ok: true, ...counts };
    } catch (e) {
      fs.rmSync(staged, { force: true });
      if (e instanceof ValidationError) throw e;
      throw new ValidationError("That file couldn't be read as a backup");
    }
  });
  route('DELETE', '/api/backup/restore', () => { if (opts.dbFile) fs.rmSync(`${opts.dbFile}.restore`, { force: true }); return { ok: true }; });
  route('GET', '/api/backup/restore', () => ({ pending: !!opts.dbFile && fs.existsSync(`${opts.dbFile}.restore`) }));

  let demoDb: DB | null = null;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const refused = refuse(req, opts.host, new Set(allowedHosts(db)));
    // Read (and drop) any body first, so a refused request doesn't hold its connection open.
    if (refused) { req.resume(); res.setHeader('Connection', 'close'); return send(res, 403, { error: refused }); }
    try {
      // The iPhone Shortcut: its own send-only key, which opens nothing else (and works while Coil is locked).
      if (url.pathname === '/api/capture') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Send captures with POST' });
        const keyId = keyFromHeader(db, req.headers.authorization);
        if (!keyId) { req.resume(); return send(res, 401, { ok: false, error: "This Shortcut's key isn't allowed. Make a new one in Coil: Settings › iPhone capture" }); }
        return send(res, 200, receive(db, await readJson(req), keyId));
      }
      if (url.pathname.startsWith('/api/')) {
        const session = readCookie(req.headers.cookie, LOCK_COOKIE);
        if (lock && !OPEN_WHILE_LOCKED.has(`${req.method} ${url.pathname}`) && !lock.isUnlocked(session)) return send(res, 401, { error: 'Locked', locked: true });
        // Demo data: started and left here, per browser.
        if (url.pathname === '/api/demo/start' && req.method === 'POST') {
          req.resume();
          const fresh = openDb(':memory:');
          await buildDemo(fresh);
          try { demoDb?.close(); } catch { /* already closed */ }
          demoDb = fresh;
          res.setHeader('Set-Cookie', `${DEMO_COOKIE}=1; Path=/; HttpOnly; SameSite=Strict`);
          return send(res, 200, { on: true });
        }
        if (url.pathname === '/api/demo/exit' && req.method === 'POST') {
          req.resume();
          res.setHeader('Set-Cookie', `${DEMO_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
          return send(res, 200, { on: false });
        }
        const inDemo = readCookie(req.headers.cookie, DEMO_COOKIE) === '1';
        if (url.pathname === '/api/demo') return send(res, 200, { on: inDemo });
        if (inDemo && (req.method !== 'GET' || url.pathname.startsWith('/api/backup')) && NOT_IN_DEMO.some((r) => r.test(url.pathname))) {
          req.resume();
          return send(res, 400, { error: "That isn't available with demo data. Leave the demo to use it with your own." });
        }
        if (inDemo && !demoDb) { demoDb = openDb(':memory:'); await buildDemo(demoDb); }
        const useDb = inDemo && !ALWAYS_YOURS.test(url.pathname) ? demoDb! : db;
        const r = routes.find((r) => r.method === req.method && r.pattern.test(url.pathname));
        if (!r) return send(res, 404, { error: 'Not found' });
        const match = url.pathname.match(r.pattern)!;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])]));
        const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readJson(req);
        const cookies: string[] = [];
        const result: any = await r.handler({ db: useDb, params, query: url.searchParams, body, session, setCookie: (c) => cookies.push(c) });
        if (cookies.length) res.setHeader('Set-Cookie', cookies);
        if (result && typeof result === 'object' && '__raw' in result) {
          // A picture shows in the page; anything else downloads. A picture never changes, so it can be kept.
          res.writeHead(200, result.inline
            ? { 'Content-Type': result.type, 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }
            : { 'Content-Type': result.type, 'Content-Disposition': `attachment; filename="${result.filename}"` });
          return res.end(result.__raw);
        }
        return send(res, 200, result ?? { ok: true });
      }
      if (opts.staticDir) return serveStatic(opts.staticDir, url.pathname, res);
      send(res, 404, { error: 'Not found' });
    } catch (err: any) {
      if (err instanceof ValidationError) return send(res, 400, { error: err.message });
      if (err instanceof SyntaxError) return send(res, 400, { error: 'Invalid JSON' });
      console.error(err);
      send(res, 500, { error: 'Something went wrong. Check the server log.' });
    }
  });
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 25 * 1024 * 1024) throw new ValidationError('Request too large');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.map': 'application/json',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

function serveStatic(dir: string, pathname: string, res: http.ServerResponse) {
  const safe = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(dir, safe);
  if (!file.startsWith(path.resolve(dir)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(dir, 'index.html'); // SPA fallback
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}
