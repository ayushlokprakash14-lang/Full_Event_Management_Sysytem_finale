import React, { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, FileSpreadsheet, Plus, Trash2, Wallet } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiRequest } from '../../lib/api';
import { downloadBudgetCsv, downloadBudgetReportPdf } from '../../lib/pdfExport';
import type { EventBudgetSummary, EventItem } from '../../types';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'SGD', 'AUD', 'CAD'];
const EXPENSE_CATEGORIES = [
  'Venue',
  'Catering',
  'Audio/Visual',
  'Marketing',
  'Speakers',
  'Security',
  'Swag & Materials',
  'Operations',
  'Other',
];

interface BudgetTrackerPanelProps {
  events: EventItem[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
}

export function BudgetTrackerPanel({
  events,
  selectedEventId,
  onSelectEvent,
}: BudgetTrackerPanelProps) {
  const { notify, confirm } = useToast();
  const [budget, setBudget] = useState<EventBudgetSummary | null>(null);
  const [loading, setLoading] = useState(false);

  // Budget config form
  const [plannedBudgetInput, setPlannedBudgetInput] = useState('0');
  const [currencyInput, setCurrencyInput] = useState('USD');
  const [notesInput, setNotesInput] = useState('');
  const [savingBudget, setSavingBudget] = useState(false);

  // Add expense form
  const [category, setCategory] = useState('Venue');
  const [description, setDescription] = useState('');
  const [vendor, setVendor] = useState('');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [addingExpense, setAddingExpense] = useState(false);

  const loadBudget = useCallback(async (eventId: string) => {
    if (!eventId) {
      setBudget(null);
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ budget: EventBudgetSummary }>(`/api/organiser/events/${eventId}/budget`);
      setBudget(res.budget);
      setPlannedBudgetInput(String(res.budget.plannedBudget));
      setCurrencyInput(res.budget.currency);
      setNotesInput(res.budget.notes);
    } catch (err) {
      notify('error', 'Failed to load budget', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadBudget(selectedEventId);
  }, [selectedEventId, loadBudget]);

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    setSavingBudget(true);
    try {
      await apiRequest(`/api/organiser/events/${selectedEventId}/budget`, {
        method: 'PUT',
        body: JSON.stringify({
          plannedBudget: Number(plannedBudgetInput),
          currency: currencyInput,
          notes: notesInput,
        }),
      });
      await loadBudget(selectedEventId);
      notify('success', 'Budget updated', 'Planned budget and currency settings saved.');
    } catch (err) {
      notify('error', 'Update failed', err instanceof ApiError ? err.message : 'Check your budget amount.');
    } finally {
      setSavingBudget(false);
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    setAddingExpense(true);
    try {
      await apiRequest(`/api/organiser/events/${selectedEventId}/expenses`, {
        method: 'POST',
        body: JSON.stringify({
          category,
          description,
          vendor,
          amount: Number(amount),
          expenseDate,
        }),
      });
      setDescription('');
      setVendor('');
      setAmount('');
      await loadBudget(selectedEventId);
      notify('success', 'Expense recorded', 'Actual spend and remaining balance updated.');
    } catch (err) {
      notify('error', 'Could not add expense', err instanceof ApiError ? err.message : 'Verify expense fields.');
    } finally {
      setAddingExpense(false);
    }
  };

  const handleDeleteExpense = async (expenseId: string, desc: string) => {
    const ok = await confirm({
      title: `Remove expense "${desc}"?`,
      description: 'This expense will be permanently deleted and the remaining event budget recalculated.',
      confirmLabel: 'Remove Expense',
      destructive: true,
    });
    if (!ok) return;

    try {
      await apiRequest(`/api/organiser/events/${selectedEventId}/expenses/${expenseId}`, {
        method: 'DELETE',
      });
      await loadBudget(selectedEventId);
      notify('info', 'Expense removed', 'Budget totals recalculated.');
    } catch (err) {
      notify('error', 'Delete failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const formatMoney = (val: number, cur = budget?.currency || 'USD') =>
    `${cur} ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0D1322] p-12 text-center space-y-2">
        <Wallet className="w-8 h-8 text-slate-500 mx-auto" />
        <p className="text-base font-medium text-white">No events configured</p>
        <p className="text-sm text-slate-400">Create an event first to track budgets and itemised expenses.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-display font-semibold text-white">Event Budget &amp; Expense Tracker</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Restricted to the authorised event organiser. Track planned allocations, actual expenses, and remaining balance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedEventId}
            onChange={(e) => onSelectEvent(e.target.value)}
            aria-label="Select event for budget"
            className="sm:w-60 px-3.5 py-2 text-sm bg-[#0D1322] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>

          {budget && (
            <>
              <button
                type="button"
                onClick={() => downloadBudgetCsv(budget)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 border border-slate-700 hover:bg-slate-800/60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => downloadBudgetReportPdf(budget)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                PDF Report
              </button>
            </>
          )}
        </div>
      </div>

      {loading || !budget ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-800 bg-[#0D1322] animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          {/* 4 KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Planned Budget</p>
              <p className="text-xl font-display font-bold text-white font-mono tabular-nums mt-1.5">
                {formatMoney(budget.plannedBudget)}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Actual Expenses</p>
              <p className="text-xl font-display font-bold text-indigo-400 font-mono tabular-nums mt-1.5">
                {formatMoney(budget.actualExpenses)}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Remaining Balance</p>
              <p
                className={`text-xl font-display font-bold font-mono tabular-nums mt-1.5 ${
                  budget.remainingBalance < 0 ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {formatMoney(budget.remainingBalance)}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-[#0D1322] p-5">
              <p className="text-xs text-slate-400">Budget Utilization</p>
              <p
                className={`text-xl font-display font-bold font-mono tabular-nums mt-1.5 ${
                  budget.utilizationPercent > 100
                    ? 'text-rose-400'
                    : budget.utilizationPercent > 85
                      ? 'text-amber-400'
                      : 'text-white'
                }`}
              >
                {budget.utilizationPercent}%
              </p>
            </div>
          </div>

          {/* Budget Plan + Category Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <form
              onSubmit={handleSaveBudget}
              className="lg:col-span-5 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4"
            >
              <h3 className="text-sm font-display font-semibold text-white">Planned Budget Allocation</h3>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label htmlFor="budget-amount" className="block text-xs text-slate-400 mb-1.5">
                    Planned Amount
                  </label>
                  <input
                    id="budget-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={plannedBudgetInput}
                    onChange={(e) => setPlannedBudgetInput(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="budget-currency" className="block text-xs text-slate-400 mb-1.5">
                    Currency
                  </label>
                  <select
                    id="budget-currency"
                    value={currencyInput}
                    onChange={(e) => setCurrencyInput(e.target.value)}
                    className="w-full px-2.5 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="budget-notes" className="block text-xs text-slate-400 mb-1.5">
                  Budget Notes (optional)
                </label>
                <input
                  id="budget-notes"
                  type="text"
                  maxLength={500}
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder="Sponsor grants, contingency cap, approval notes..."
                  className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <button
                type="submit"
                disabled={savingBudget}
                className="w-full py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
              >
                {savingBudget ? 'Saving...' : 'Save Budget Plan'}
              </button>
            </form>

            <div className="lg:col-span-7 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-display font-semibold text-white">Category-Wise Spend</h3>
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  {budget.categoryBreakdown.length} active categories
                </span>
              </div>
              {budget.categoryBreakdown.length === 0 ? (
                <div className="h-52 flex items-center justify-center text-sm text-slate-500">
                  Record an expense below to populate the category chart.
                </div>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={budget.categoryBreakdown}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                      <XAxis dataKey="category" stroke="#94A3B8" fontSize={11} tickLine={false} />
                      <YAxis stroke="#94A3B8" fontSize={11} tickLine={false} />
                      <Tooltip
                        formatter={(value) => [formatMoney(Number(value ?? 0)), 'Spend']}
                        contentStyle={{
                          backgroundColor: '#0D1322',
                          borderColor: '#334155',
                          borderRadius: '8px',
                          fontSize: '12px',
                          color: '#F8FAFC',
                        }}
                      />
                      <Bar dataKey="amount" fill="#4F46E5" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          {/* Add Expense Form + Ledger Table */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <form
              onSubmit={handleAddExpense}
              className="lg:col-span-4 rounded-xl border border-slate-800/80 bg-[#0D1322] p-6 space-y-3.5"
            >
              <h3 className="text-sm font-display font-semibold text-white">Record Expense</h3>

              <div>
                <label htmlFor="exp-cat" className="block text-xs text-slate-400 mb-1">
                  Category
                </label>
                <select
                  id="exp-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                >
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="exp-desc" className="block text-xs text-slate-400 mb-1">
                  Description
                </label>
                <input
                  id="exp-desc"
                  type="text"
                  required
                  minLength={2}
                  maxLength={200}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Stage lighting & wireless microphones"
                  className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="exp-amt" className="block text-xs text-slate-400 mb-1">
                    Amount ({budget.currency})
                  </label>
                  <input
                    id="exp-amt"
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="450.00"
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="exp-date" className="block text-xs text-slate-400 mb-1">
                    Date
                  </label>
                  <input
                    id="exp-date"
                    type="date"
                    required
                    value={expenseDate}
                    onChange={(e) => setExpenseDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-[#070B14] border border-slate-800 rounded-lg text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="exp-vendor" className="block text-xs text-slate-400 mb-1">
                  Vendor (optional)
                </label>
                <input
                  id="exp-vendor"
                  type="text"
                  maxLength={100}
                  value={vendor}
                  onChange={(e) => setVendor(e.target.value)}
                  placeholder="Apex AV Rentals"
                  className="w-full px-3 py-2 text-sm bg-[#070B14] border border-slate-800 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <button
                type="submit"
                disabled={addingExpense}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors"
              >
                <Plus className="w-4 h-4" />
                {addingExpense ? 'Adding...' : 'Add Expense'}
              </button>
            </form>

            <div className="lg:col-span-8 rounded-xl border border-slate-800/80 bg-[#0D1322] overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
                <h3 className="text-sm font-display font-semibold text-white">Expense Ledger</h3>
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  {budget.expenses.length} item{budget.expenses.length === 1 ? '' : 's'}
                </span>
              </div>

              {budget.expenses.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-400">
                  No expenses recorded for this event yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs text-slate-400 border-b border-slate-800/80 bg-[#090E1A]">
                      <tr>
                        <th className="px-5 py-3 font-medium">Date</th>
                        <th className="px-4 py-3 font-medium">Category</th>
                        <th className="px-4 py-3 font-medium">Description</th>
                        <th className="px-4 py-3 font-medium text-right">Amount</th>
                        <th className="px-5 py-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {budget.expenses.map((ex) => (
                        <tr key={ex.id} className="hover:bg-slate-800/25 transition-colors">
                          <td className="px-5 py-3 text-xs font-mono text-slate-400 tabular-nums whitespace-nowrap">
                            {ex.expenseDate}
                          </td>
                          <td className="px-4 py-3 text-xs text-indigo-300 font-medium whitespace-nowrap">
                            {ex.category}
                          </td>
                          <td className="px-4 py-3">
                            <p className="text-xs font-medium text-white">{ex.description}</p>
                            {ex.vendor && <p className="text-[11px] text-slate-500">{ex.vendor}</p>}
                          </td>
                          <td className="px-4 py-3 text-xs font-mono font-semibold text-slate-100 text-right tabular-nums whitespace-nowrap">
                            {formatMoney(ex.amount)}
                          </td>
                          <td className="px-5 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => void handleDeleteExpense(ex.id, ex.description)}
                              aria-label={`Delete ${ex.description}`}
                              className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
