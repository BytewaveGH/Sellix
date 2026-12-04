'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button, Card, SectionTitle } from '@/components/kit/ui'
import { Input, Segmented, toNum } from '@/components/kit/form'
import { useEateryActions, type OwnerData } from '@/lib/eatery/hooks'
import {
  dailyExpenseNames,
  dayKey,
  expenseBuckets,
  expenseCategoryFor,
  expenseName,
  profitReport,
  type ExpenseGrain,
} from '@/lib/eatery/costing'
import { formatMoney } from '@/lib/eatery/menu'
import type { Expense, Restaurant } from '@/lib/eatery/types'

type Owner = OwnerData & { restaurant: Restaurant }
type Row = { name: string; amount: string; daily: boolean }

const BAR = '#7C3AED' // "Running costs" on the profit card
const BAR_PAST = '#C4B5FD'

// ── Daily sheet: the same expenses every day, plus extras ──

export const DailyExpenseSheet = ({ o, now }: { o: Owner; now: Date }) => {
  const r = o.restaurant
  const actions = useEateryActions()
  const [date, setDate] = useState(dayKey(now))
  const [rows, setRows] = useState<Row[]>([])
  const [newName, setNewName] = useState('')
  const [keepDaily, setKeepDaily] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const money = (n: number) => formatMoney(n, r.currency)

  const dayExpenses = useMemo(() => o.expenses.filter((e) => e.date === date), [o.expenses, date])
  const listKey = (r.dailyExpenses ?? []).join('|')

  // Rows: the daily list, then anything else already recorded that day. Reset on a new day or list.
  useEffect(() => {
    const daily = dailyExpenseNames(r.dailyExpenses)
    const sums = new Map<string, { name: string; amount: number }>()
    dayExpenses.forEach((e) => {
      const n = expenseName(e)
      const cur = sums.get(n.toLowerCase()) ?? { name: n, amount: 0 }
      cur.amount += e.amount
      sums.set(n.toLowerCase(), cur)
    })
    const out: Row[] = daily.map((name) => {
      const s = sums.get(name.toLowerCase())
      return { name, amount: s ? String(Math.round(s.amount * 100) / 100) : '', daily: true }
    })
    sums.forEach((s, k) => {
      if (!daily.some((d) => d.toLowerCase() === k))
        out.push({ name: s.name, amount: String(Math.round(s.amount * 100) / 100), daily: false })
    })
    setRows(out)
    setSaved(false)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, listKey, dayExpenses.length])

  const total = rows.reduce((s, x) => s + Math.max(0, toNum(x.amount)), 0)
  const from = new Date(`${date}T00:00:00`)
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1)
  const rep = profitReport({ orders: o.orders, stockMoves: o.stockMoves, expenses: [], recipes: o.recipes }, from, to)
  const left = rep.sales - total

  const setAmount = (i: number, amount: string) => {
    setSaved(false)
    setRows((rs) => rs.map((x, j) => (j === i ? { ...x, amount } : x)))
  }

  const saveList = async (names: string[]) => {
    try {
      await actions.update('restaurants', r.id, { dailyExpenses: names })
    } catch {
      setError('Couldn’t update your daily list.')
    }
  }

  const addLine = () => {
    const name = newName.trim().slice(0, 80)
    if (!name) return
    if (rows.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
      setError(`${name} is already on the sheet`)
      return
    }
    setError(null)
    setRows((rs) => [...rs, { name, amount: '', daily: keepDaily }])
    setNewName('')
    if (keepDaily) void saveList([...dailyExpenseNames(r.dailyExpenses), name])
  }

  const dropFromList = (name: string) => {
    // Keep the row for today if it has an amount; it just won't come back tomorrow.
    setRows((rs) => rs.flatMap((x) => (x.name !== name ? [x] : x.amount !== '' ? [{ ...x, daily: false }] : [])))
    void saveList(dailyExpenseNames(r.dailyExpenses).filter((n) => n.toLowerCase() !== name.toLowerCase() && n.toLowerCase() !== 'meat'))
  }

  const save = async () => {
    setError(null)
    setSaving(true)
    try {
      for (const row of rows) {
        const amount = Math.round(Math.max(0, toNum(row.amount)) * 100) / 100
        const existing = dayExpenses.filter((e) => expenseName(e).toLowerCase() === row.name.toLowerCase())
        const [first, ...extra] = existing
        if (amount > 0) {
          if (first) {
            if (first.amount !== amount || extra.length) await actions.update('expenses', first.id, { amount })
          } else {
            await actions.create('expenses', {
              restaurantId: r.id,
              name: row.name,
              category: expenseCategoryFor(row.name),
              amount,
              date,
            } as Omit<Expense, 'id'>)
          }
          for (const e of extra) await actions.remove('expenses', e.id)
        } else {
          for (const e of existing) await actions.remove('expenses', e.id)
        }
      }
      setSaved(true)
    } catch {
      setError('Couldn’t save everything. Check the amounts and try again.')
    } finally {
      setSaving(false)
    }
  }

  const isToday = date === dayKey(now)
  return (
    <Card className="p-5 mb-4">
      <SectionTitle
        title="Daily expenses"
        hint="Type what you spent today. Your daily list comes back every day — Meat is always on it."
        action={
          <input
            type="date"
            aria-label="Day"
            value={date}
            max={dayKey(now)}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="h-9 rounded-lg border border-stone-200 bg-white px-2 text-sm"
          />
        }
      />

      <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
        {rows.map((row, i) => (
          <li key={row.name} className="flex items-center gap-2 px-3 py-2">
            <label htmlFor={`dx-${i}`} className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-800">
              {row.name}
              {!row.daily && <span className="ml-1.5 text-[11px] font-normal text-stone-400">today only</span>}
            </label>
            <div className="w-32 flex-shrink-0">
              <Input
                id={`dx-${i}`}
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                prefix={r.currency === 'GHS' ? '₵' : undefined}
                placeholder="0"
                value={row.amount}
                onChange={(e) => setAmount(i, e.target.value)}
              />
            </div>
            {row.daily && row.name.toLowerCase() !== 'meat' ? (
              <button
                type="button"
                aria-label={`Take ${row.name} off the daily list`}
                title="Take off the daily list"
                onClick={() => dropFromList(row.name)}
                className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <span className="w-9 flex-shrink-0" />
            )}
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <Input
            aria-label="New expense name"
            value={newName}
            maxLength={80}
            placeholder="Add another expense, e.g. Charcoal"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addLine()}
          />
        </div>
        <label className="flex items-center gap-1.5 text-xs font-semibold text-stone-600">
          <input type="checkbox" checked={keepDaily} onChange={(e) => setKeepDaily(e.target.checked)} className="h-4 w-4" />
          Every day
        </label>
        <Button variant="secondary" icon={Plus} onClick={addLine} disabled={!newName.trim()}>
          Add
        </Button>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-stone-50 p-3">
          <dt className="text-xs font-semibold text-stone-500">Collected {isToday ? 'today' : 'that day'}</dt>
          <dd className="text-lg font-extrabold tabular-nums text-stone-900">{money(rep.sales)}</dd>
        </div>
        <div className="rounded-xl bg-stone-50 p-3">
          <dt className="text-xs font-semibold text-stone-500">Expenses</dt>
          <dd className="text-lg font-extrabold tabular-nums text-stone-900">− {money(total)}</dd>
        </div>
        <div className={cn('rounded-xl p-3', left < 0 ? 'bg-rose-50' : 'bg-emerald-50')}>
          <dt className="text-xs font-semibold text-stone-500">Left</dt>
          <dd className={cn('text-lg font-extrabold tabular-nums', left < 0 ? 'text-rose-700' : 'text-emerald-700')}>{money(left)}</dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        {error && <p className="mr-auto text-sm font-semibold text-rose-700">{error}</p>}
        {saved && !error && <p className="mr-auto text-sm font-semibold text-emerald-700">Saved</p>}
        <Button loading={saving} onClick={() => void save()}>
          Save {isToday ? 'today’s' : 'the day’s'} expenses
        </Button>
      </div>
    </Card>
  )
}

// ── Trends: compare days, weeks and months ──

const GRAINS: { value: ExpenseGrain; label: string; count: number; unit: string }[] = [
  { value: 'day', label: 'Daily', count: 14, unit: 'day' },
  { value: 'week', label: 'Weekly', count: 8, unit: 'week' },
  { value: 'month', label: 'Monthly', count: 6, unit: 'month' },
]

export const ExpenseTrends = ({ o, now }: { o: Owner; now: Date }) => {
  const r = o.restaurant
  const [grain, setGrain] = useState<ExpenseGrain>('day')
  const g = GRAINS.find((x) => x.value === grain)!
  const buckets = useMemo(() => expenseBuckets(o.expenses, grain, now, g.count), [o.expenses, grain, now, g.count])
  const [picked, setPicked] = useState<number | null>(null)
  useEffect(() => setPicked(null), [grain])
  const money = (n: number) => formatMoney(Math.round(n), r.currency)

  const sel = picked ?? buckets.length - 1
  const cur = buckets[sel]
  const prev = buckets[sel - 1]
  const max = Math.max(...buckets.map((b) => b.total), 1)
  const avg = buckets.reduce((s, b) => s + b.total, 0) / buckets.length
  const change = prev && prev.total > 0 ? (cur.total - prev.total) / prev.total : null

  const names = Array.from(new Set([...Array.from(cur.byName.keys()), ...(prev ? Array.from(prev.byName.keys()) : [])]))
    .map((k) => ({
      name: cur.byName.get(k)?.name ?? prev?.byName.get(k)?.name ?? k,
      now: cur.byName.get(k)?.amount ?? 0,
      before: prev?.byName.get(k)?.amount ?? 0,
    }))
    .sort((a, b) => b.now - a.now || b.before - a.before)

  return (
    <Card className="p-5 mb-4">
      <SectionTitle title="Expenses over time" hint={`Last ${g.count} ${g.unit}s · tap a bar to compare it with the one before`} />
      <div className="mb-4 max-w-sm">
        <Segmented
          ariaLabel="Compare by"
          value={grain}
          onChange={setGrain}
          options={GRAINS.map((x) => ({ value: x.value, label: x.label }))}
        />
      </div>

      <dl className="mb-4 grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-stone-50 p-3">
          <dt className="truncate text-xs font-semibold text-stone-500">{cur.title}</dt>
          <dd className="text-lg font-extrabold tabular-nums text-stone-900">{money(cur.total)}</dd>
        </div>
        <div className="rounded-xl bg-stone-50 p-3">
          <dt className="truncate text-xs font-semibold text-stone-500">{prev ? prev.title : 'Before'}</dt>
          <dd className="text-lg font-extrabold tabular-nums text-stone-900">{prev ? money(prev.total) : '—'}</dd>
          {change !== null && (
            <dd className={cn('flex items-center gap-0.5 text-[11px] font-bold', change > 0 ? 'text-rose-700' : 'text-emerald-700')}>
              {change > 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
              {Math.abs(Math.round(change * 100))}% {change > 0 ? 'more' : 'less'}
            </dd>
          )}
        </div>
        <div className="rounded-xl bg-stone-50 p-3">
          <dt className="text-xs font-semibold text-stone-500">Average a {g.unit}</dt>
          <dd className="text-lg font-extrabold tabular-nums text-stone-900">{money(avg)}</dd>
        </div>
      </dl>

      {/* Single series: one hue; the selected bar is the strong step. Numbers are in the tooltip and the table below. */}
      <div className="relative">
        <div
          className="absolute inset-x-0 border-t border-dashed border-stone-300"
          style={{ bottom: `${(avg / max) * 100}%` }}
          aria-hidden
        />
        <ul className="flex h-40 items-end gap-1" aria-label={`Expenses by ${g.unit}`}>
          {buckets.map((b, i) => (
            <li key={b.from.toISOString()} className="group relative flex h-full min-w-0 flex-1 flex-col justify-end">
              <button
                type="button"
                onClick={() => setPicked(i)}
                aria-pressed={i === sel}
                aria-label={`${b.title}: ${money(b.total)}`}
                className="flex h-full w-full items-end rounded-t-[4px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600"
              >
                <span
                  className="block w-full rounded-t-[4px] transition-[height]"
                  style={{ height: `${b.total > 0 ? Math.max(2, (b.total / max) * 100) : 0}%`, background: i === sel ? BAR : BAR_PAST }}
                />
              </button>
              <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-stone-900 px-2 py-1 text-[11px] font-semibold text-white group-hover:block">
                {b.title} · {money(b.total)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-1 flex gap-1 border-t border-stone-200 pt-1">
        {buckets.map((b, i) => (
          <span
            key={b.from.toISOString()}
            className={cn(
              'min-w-0 flex-1 truncate text-center text-[10px] tabular-nums',
              i === sel ? 'font-bold text-stone-900' : 'text-stone-400'
            )}
          >
            {b.label}
          </span>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-stone-400">Dashed line: average a {g.unit}</p>

      {names.length > 0 && (
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] text-stone-400">
              <th className="pb-1 font-semibold">Expense</th>
              <th className="pb-1 text-right font-semibold">{cur.title}</th>
              {prev && <th className="pb-1 text-right font-semibold">{prev.title}</th>}
              {prev && <th className="pb-1 text-right font-semibold">Change</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {names.map((n) => {
              const d = n.now - n.before
              return (
                <tr key={n.name}>
                  <td className="max-w-[10rem] truncate py-1.5 font-semibold text-stone-800">{n.name}</td>
                  <td className="py-1.5 text-right tabular-nums text-stone-900">{money(n.now)}</td>
                  {prev && <td className="py-1.5 text-right tabular-nums text-stone-600">{money(n.before)}</td>}
                  {prev && (
                    <td
                      className={cn(
                        'py-1.5 text-right tabular-nums font-semibold',
                        d > 0 ? 'text-rose-700' : d < 0 ? 'text-emerald-700' : 'text-stone-400'
                      )}
                    >
                      {d === 0 ? '—' : `${d > 0 ? '+' : '−'}${money(Math.abs(d))}`}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Card>
  )
}
