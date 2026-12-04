'use client'

// Import from a spreadsheet (CSV) and export to one, for properties & units,
// tenants & tenancies, and rent payments (_logics/spreadsheet.ts). Shows what
// each row will do before anything is saved; saves with the usual endpoints.

import React, { useEffect, useMemo, useState } from 'react'
import { Download, FileDown, FileUp } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { downloadCsv } from '@/lib/eatery/sales'
import { Button } from './ui'
import { Drawer, Field, Textarea } from './form'
import { useRealEstateActions, usePortfolio } from '../_logics/hooks'
import { todayISO } from '../_logics/calc'
import {
  csvName,
  PAYMENTS_SAMPLE,
  paymentsToCsv,
  planPaymentsImport,
  planTenantsImport,
  planUnitsImport,
  runPaymentsImport,
  runTenantsImport,
  runUnitsImport,
  TENANTS_SAMPLE,
  tenantsToCsv,
  UNITS_SAMPLE,
  unitsToCsv,
  type Action,
  type PaymentsPlan,
  type PreviewRow,
  type RunResult,
  type TenantsPlan,
  type UnitsPlan,
  type Writer,
} from '../_logics/spreadsheet'

export type SheetKind = 'units' | 'tenants' | 'payments'

type Plan = UnitsPlan | TenantsPlan | PaymentsPlan

const KINDS: Record<
  SheetKind,
  {
    title: string
    noun: string
    file: string
    description: string
    sample: string
    placeholder: string
    columns: React.ReactNode
  }
> = {
  units: {
    title: 'Import properties & units',
    noun: 'record',
    file: 'properties-and-units',
    description: 'One row per unit (room, flat, shop). New properties are added; units already there are updated by name.',
    sample: UNITS_SAMPLE,
    placeholder: 'property,unit,monthlyRent\nAsokwa Compound,Room 1,450\nAsokwa Compound,Room 2,450',
    columns: (
      <>
        <li>
          <b>property</b> (needed), type, address, city, region — a property row without a unit adds just the property.
        </li>
        <li>
          <b>unit</b>, roomType (one of your room types), rentalMode (Long-term rent or Short stay), monthlyRent, nightlyRate, maxGuests,
          availability (Available, Under maintenance, Unlisted), notes.
        </li>
        <li>A unit with no rent takes its room type’s rent. Empty cells leave existing records as they are.</li>
      </>
    ),
  },
  tenants: {
    title: 'Import tenants',
    noun: 'record',
    file: 'tenants',
    description:
      'One row per tenant. Name a unit and a move-in date to move them in, with the advance they paid. Tenants already here are matched by phone number.',
    sample: TENANTS_SAMPLE,
    placeholder:
      'name,phone,unit,moveIn,monthlyRent,paidEvery,advancePaid\nAma Mensah,024 412 3456,Room 1,01/03/2025,450,1 year advance,5400',
    columns: (
      <>
        <li>
          <b>name</b> and <b>phone</b> (needed for new tenants), email, idType, idNumber, occupation, emergencyContactName,
          emergencyContactPhone, notes.
        </li>
        <li>
          To move them in: <b>unit</b> (and property if two have the same name), <b>moveIn</b>, leaseEnd, monthlyRent (else the unit’s
          rent), paidEvery (Monthly, Every 6 months, 1 year advance…), deposit, advancePaid, paymentMethod.
        </li>
        <li>Dates like 01/03/2025 are day first. A unit someone already rents is left alone.</li>
      </>
    ),
  },
  payments: {
    title: 'Import rent payments',
    noun: 'payment',
    file: 'rent-payments',
    description: 'One row per payment. Each is matched to the tenant’s tenancy; payments already recorded are skipped.',
    sample: PAYMENTS_SAMPLE,
    placeholder: 'paidOn,tenant,phone,amount,method\n01/03/2025,Ama Mensah,024 412 3456,5400,Mobile money',
    columns: (
      <>
        <li>
          <b>amount</b> and <b>paidOn</b> (needed), <b>tenant</b> or <b>phone</b>, unit (and property) if they rent more than one, method
          (Cash, Mobile money, Bank transfer), reference, note.
        </li>
        <li>Import tenants first: a payment needs their tenancy.</li>
      </>
    ),
  },
}

const BADGE: Record<Action, { label: string; className: string }> = {
  create: { label: 'New', className: 'bg-emerald-50 text-emerald-700' },
  update: { label: 'Update', className: 'bg-sky-50 text-sky-700' },
  same: { label: 'No change', className: 'bg-stone-100 text-stone-500' },
  skip: { label: 'Skipped', className: 'bg-rose-50 text-rose-700' },
}

// Export button: the whole collection, the same columns the import reads.
export const SpreadsheetExport = ({ kind }: { kind: SheetKind }) => {
  const p = usePortfolio()
  const today = todayISO()
  const empty = kind === 'units' ? !p.properties.length : kind === 'tenants' ? !p.tenants.length : !p.payments.length
  return (
    <Button
      variant="secondary"
      icon={FileDown}
      disabled={p.isLoading || empty}
      onClick={() =>
        downloadCsv(
          csvName(KINDS[kind].file, today),
          kind === 'units' ? unitsToCsv(p.properties, p.units, p.unitTypes) : kind === 'tenants' ? tenantsToCsv(p, today) : paymentsToCsv(p)
        )
      }
    >
      Export
    </Button>
  )
}

export const SpreadsheetImport = ({ kind, open, onOpenChange }: { kind: SheetKind; open: boolean; onOpenChange: (o: boolean) => void }) => {
  const p = usePortfolio()
  const actions = useRealEstateActions()
  const k = KINDS[kind]
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setText('')
    setFileName('')
    setFailed(null)
  }, [open])

  const today = todayISO()
  const plan = useMemo<Plan | null>(() => {
    if (!text.trim()) return null
    if (kind === 'units') return planUnitsImport(text, p)
    if (kind === 'tenants') return planTenantsImport(text, p, today)
    return planPaymentsImport(text, p, today)
  }, [text, kind, p, today])
  const rows: PreviewRow[] = plan?.preview ?? []
  const count = (a: Action) => rows.filter((r) => r.action === a).length
  const todo = plan?.todo ?? 0

  const readFile = async (file: File | undefined) => {
    if (!file) return
    setFileName(file.name)
    setText(await file.text())
  }

  const submit = async () => {
    if (!plan || !todo) return
    setSaving(true)
    setFailed(null)
    try {
      const res: RunResult = await actions.batch((w: Writer) =>
        kind === 'units'
          ? runUnitsImport(plan as UnitsPlan, w)
          : kind === 'tenants'
            ? runTenantsImport(plan as TenantsPlan, w)
            : runPaymentsImport(plan as PaymentsPlan, w)
      )
      toast.success(
        [res.created && `${res.created} added`, res.updated && `${res.updated} updated`].filter(Boolean).join(', ') || 'Nothing to change'
      )
      onOpenChange(false)
    } catch {
      // The toast says why. Rows saved before it stay saved; the preview now
      // shows them as "No change", so importing again finishes the rest.
      setFailed('The import stopped part-way. What was saved is kept — import the same file again to finish the rest.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      wide
      title={k.title}
      description={k.description}
      error={failed ? { message: failed } : plan?.error ? { message: plan.error } : null}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={saving} disabled={!todo || p.isLoading} onClick={() => void submit()}>
            {todo ? `Import ${todo} ${k.noun}${todo === 1 ? '' : 's'}` : 'Import'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-stone-200 px-4 text-sm font-semibold text-stone-700 hover:border-endeavour hover:text-endeavour">
            <FileUp className="h-4 w-4" />
            {fileName || 'Choose a file'}
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/plain"
              className="sr-only"
              aria-label={`${k.title} file`}
              onChange={(e) => void readFile(e.target.files?.[0])}
            />
          </label>
          <Button variant="ghost" size="sm" icon={Download} onClick={() => downloadCsv(`${k.file}-sample.csv`, k.sample)}>
            Sample file
          </Button>
        </div>

        <Field
          label="Or paste from a spreadsheet"
          htmlFor={`${kind}-paste`}
          hint="Copy the rows from Excel or Google Sheets, header row included."
        >
          <Textarea
            id={`${kind}-paste`}
            rows={5}
            value={text}
            onChange={(e) => {
              setFileName('')
              setText(e.target.value)
            }}
            placeholder={k.placeholder}
          />
        </Field>

        <details className="rounded-xl bg-stone-50 px-4 py-3 text-xs text-stone-600">
          <summary className="cursor-pointer font-semibold text-stone-700">Spreadsheet columns</summary>
          <ul className="mt-2 flex list-disc flex-col gap-1 pl-4">
            {k.columns}
            <li>Export gives a filled-in file with the same columns; change it and import it back.</li>
          </ul>
        </details>

        {rows.length > 0 && (
          <div>
            <p className="text-sm font-semibold text-stone-700" aria-live="polite">
              {[
                count('create') && `${count('create')} new`,
                count('update') && `${count('update')} to update`,
                count('same') && `${count('same')} unchanged`,
                count('skip') && `${count('skip')} skipped`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <ul className="mt-2 divide-y divide-stone-100 rounded-xl border border-stone-200" aria-label="Import preview">
              {rows.map((r) => (
                <li key={r.line} className="flex items-start gap-3 px-3 py-2 text-sm">
                  <span
                    className={cn('mt-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap', BADGE[r.action].className)}
                  >
                    {BADGE[r.action].label}
                  </span>
                  <span className="min-w-0 w-2/5 truncate font-semibold text-stone-800">{r.label}</span>
                  <span className="min-w-0 flex-1 text-xs text-stone-500">{r.detail}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Drawer>
  )
}

// Import + Export, for a page header.
export const SpreadsheetButtons = ({ kind, canImport }: { kind: SheetKind; canImport: boolean }) => {
  const [open, setOpen] = useState(false)
  return (
    <>
      {canImport && (
        <Button variant="secondary" icon={FileUp} onClick={() => setOpen(true)}>
          Import
        </Button>
      )}
      <SpreadsheetExport kind={kind} />
      {canImport && <SpreadsheetImport kind={kind} open={open} onOpenChange={setOpen} />}
    </>
  )
}
