// Real estate to and from spreadsheets (CSV), so a landlord can bring their
// existing records over in one go instead of typing them in one by one:
//
//   • Properties & units  (Properties page)
//   • Tenants & tenancies (Tenants page) — a unit and move-in date moves the
//     tenant in, like "Move tenant in", with the advance they paid
//   • Rent payments       (Rent page)
//
// Pure: plan*() reads a file and says what it will do, row by row, before
// anything is saved; run*() then saves it with the usual endpoints (POST/PUT
// /real-estate/<resource>) — no new backend. Exported files read back in, and
// importing the same file twice changes nothing the second time.

import { parseCsv } from '@/lib/store/product-csv'
import { toCsv } from '@/lib/eatery/sales'
import { leaseState, toISODate } from './calc'
import { BILLING_CYCLES, PAYMENT_METHODS, PROPERTY_TYPES, RENTAL_MODES, paymentMethodLabel, propertyTypeLabel } from './constants'
import type {
  Lease,
  PaymentMethod,
  Property,
  PropertyType,
  RentalMode,
  RentPayment,
  ResourceMap,
  ResourceName,
  Tenant,
  Unit,
  UnitAvailability,
  UnitType,
} from './types'

// ── Shared ──────────────────────────────────────────────────────────────────

export type Action = 'create' | 'update' | 'same' | 'skip'
export type PreviewRow = { line: number; label: string; action: Action; detail: string }

// What the runners need: the data source's create and update.
export type Writer = {
  create<R extends ResourceName>(r: R, body: Omit<ResourceMap[R], 'id'>): Promise<ResourceMap[R]>
  update<R extends ResourceName>(r: R, id: number, body: Partial<Omit<ResourceMap[R], 'id'>>): Promise<ResourceMap[R]>
}
export type RunResult = { created: number; updated: number }

type Row = Record<string, string> & { line: number }

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s_\-()./:]+/g, '')
const same = (a: string | undefined, b: string | undefined) =>
  (a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === (b ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

// Undo the quote toCsv puts before a cell that looks like a formula ('+233…).
const unguard = (s: string) => s.trim().replace(/^'(?=[=+\-@])/, '')

// Rows keyed by column, from a header row that names at least `need`.
const readTable = (text: string, headers: Record<string, string>, need: string[], what: string): { rows: Row[]; error?: string } => {
  const table = parseCsv(text)
    .map((r) => r.map(unguard))
    .filter((r) => r.some(Boolean))
  if (!table.length) return { rows: [], error: 'There’s nothing in it' }
  const cols = table[0].map((h) => headers[norm(h)])
  const missing = need.filter((n) => !cols.includes(n))
  if (missing.length)
    return {
      rows: [],
      error: `The first row must name the columns — it needs ${missing.join(' and ')}. Download the sample to see the layout of ${what}.`,
    }
  const rows = table.slice(1).map((r, i) => {
    const row = { line: i + 2 } as Row
    cols.forEach((c, j) => {
      if (c && row[c] === undefined) row[c] = (r[j] ?? '').trim()
    })
    return row
  })
  return { rows }
}

// "₵1,200", "GHS 350.50", "350" → 350. Blank → undefined; not a number → NaN.
export const parseMoney = (s: string | undefined): number | undefined => {
  const t = (s ?? '')
    .replace(/GH₵|GHS|GHC|₵|cedis?/gi, '')
    .replace(/[,\s]/g, '')
    .trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 ? n : NaN
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const isoOf = (y: number, m: number, d: number) => {
  const date = new Date(y, m - 1, d)
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? toISODate(date) : null
}

// Dates the way people type them in Ghana: 2025-03-01, 01/03/2025 (day
// first), 1 Mar 2025, March 1, 2025, or an Excel day number. Blank →
// undefined; anything else → null.
export const parseDay = (s: string | undefined): string | null | undefined => {
  const t = (s ?? '').trim()
  if (!t) return undefined
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/)
  if (m) return isoOf(+m[1], +m[2], +m[3])
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/)
  if (m) return isoOf(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1])
  m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,})\.?,?\s+(\d{4})$/i)
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return isoOf(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1])
  m = t.match(/^([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i)
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return isoOf(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2])
  if (/^\d{5}$/.test(t) && +t > 20000 && +t < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + +t * 86400000)
    return isoOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
  }
  return null
}

// "12", "1 year advance", "Monthly", "Every 3 months", "2 years" → months.
export const parseCycle = (s: string | undefined): number | undefined | null => {
  const t = (s ?? '').trim().toLowerCase()
  if (!t) return undefined
  if (/^(monthly|month|1 month)$/.test(t)) return 1
  if (/^(yearly|annual|annually|year)$/.test(t)) return 12
  const y = t.match(/(\d+)\s*(years?|yrs?)/)
  if (y) return +y[1] * 12
  const n = t.match(/(\d+)/)
  return n && +n[1] >= 1 && +n[1] <= 60 ? +n[1] : null
}

// Ghana numbers written either way (024 412 3456, +233 24 412 3456) are the same person.
export const phoneKey = (s: string | undefined) => {
  const d = (s ?? '').replace(/\D/g, '')
  return d.length >= 9 ? d.slice(-9) : d
}

const pick = <T extends string>(
  options: { value: T; label: string }[],
  s: string | undefined,
  extra: Record<string, T> = {}
): T | undefined | null => {
  const t = norm(s ?? '')
  if (!t) return undefined
  return options.find((o) => norm(o.value) === t || norm(o.label) === t)?.value ?? extra[t] ?? null
}

const ID_TYPES: { value: NonNullable<Tenant['idType']>; label: string }[] = [
  { value: 'ghana-card', label: 'Ghana Card' },
  { value: 'passport', label: 'Passport' },
  { value: 'voter-id', label: "Voter's ID" },
  { value: 'drivers-license', label: "Driver's licence" },
  { value: 'other', label: 'Other' },
]
const ID_WORDS: Record<string, NonNullable<Tenant['idType']>> = {
  ghanacard: 'ghana-card',
  nationalid: 'ghana-card',
  nia: 'ghana-card',
  votersid: 'voter-id',
  voterid: 'voter-id',
  driverslicense: 'drivers-license',
  driverslicence: 'drivers-license',
  license: 'drivers-license',
  licence: 'drivers-license',
}
const METHOD_WORDS: Record<string, PaymentMethod> = {
  momo: 'momo',
  mobilemoney: 'momo',
  mtnmomo: 'momo',
  bank: 'bank',
  banktransfer: 'bank',
  transfer: 'bank',
  cheque: 'bank',
  cash: 'cash',
}
const MODE_WORDS: Record<string, RentalMode> = {
  longterm: 'long-term',
  monthly: 'long-term',
  rent: 'long-term',
  shortstay: 'short-stay',
  nightly: 'short-stay',
  airbnb: 'short-stay',
}
const AVAILABILITY: { value: UnitAvailability; label: string }[] = [
  { value: 'available', label: 'Available' },
  { value: 'maintenance', label: 'Under maintenance' },
  { value: 'unlisted', label: 'Unlisted' },
]
const AVAILABILITY_WORDS: Record<string, UnitAvailability> = {
  maintenance: 'maintenance',
  repairs: 'maintenance',
  underrepair: 'maintenance',
  hidden: 'unlisted',
  notlisted: 'unlisted',
  vacant: 'available',
  free: 'available',
}
const TYPE_WORDS: Record<string, PropertyType> = {
  compound: 'compound-house',
  apartment: 'apartment-building',
  apartments: 'apartment-building',
  flats: 'apartment-building',
  airbnb: 'short-stay',
  house: 'single-family',
  home: 'single-family',
  shop: 'commercial',
  office: 'commercial',
  plot: 'land',
}

const amount = (n: number | undefined) => (n === undefined ? '' : String(Math.round(n * 100) / 100))

// Where a unit is, from the property and unit cells. The property may be left
// out when the unit's name is unique across the portfolio.
const findUnit = (propertyName: string, unitName: string, units: Unit[], properties: Property[]): { unit?: Unit; problem?: string } => {
  if (!unitName) return {}
  if (propertyName) {
    const property = properties.find((p) => same(p.name, propertyName))
    if (!property) return { problem: `no property called “${propertyName}”` }
    const unit = units.find((u) => u.propertyId === property.id && same(u.name, unitName))
    return unit ? { unit } : { problem: `${property.name} has no unit “${unitName}”` }
  }
  const matches = units.filter((u) => same(u.name, unitName))
  if (matches.length === 1) return { unit: matches[0] }
  return { problem: matches.length ? `more than one unit is called “${unitName}” — add the property` : `no unit called “${unitName}”` }
}

// ── Properties & units ──────────────────────────────────────────────────────

export const UNIT_COLUMNS = [
  'property',
  'type',
  'address',
  'city',
  'region',
  'unit',
  'roomType',
  'rentalMode',
  'monthlyRent',
  'nightlyRate',
  'maxGuests',
  'availability',
  'notes',
] as const

const UNIT_HEADERS: Record<string, string> = {
  property: 'property',
  propertyname: 'property',
  building: 'property',
  house: 'property',
  type: 'type',
  propertytype: 'type',
  address: 'address',
  location: 'address',
  street: 'address',
  city: 'city',
  town: 'city',
  region: 'region',
  unit: 'unit',
  unitname: 'unit',
  room: 'unit',
  roomname: 'unit',
  flat: 'unit',
  roomtype: 'roomType',
  unittype: 'roomType',
  kind: 'roomType',
  rentalmode: 'rentalMode',
  mode: 'rentalMode',
  monthlyrent: 'monthlyRent',
  rent: 'monthlyRent',
  rentpermonth: 'monthlyRent',
  nightlyrate: 'nightlyRate',
  pernight: 'nightlyRate',
  maxguests: 'maxGuests',
  guests: 'maxGuests',
  availability: 'availability',
  status: 'availability',
  notes: 'notes',
  note: 'notes',
}

export const unitsToCsv = (properties: Property[], units: Unit[], unitTypes: UnitType[]) => {
  const typeName = new Map(unitTypes.map((t) => [t.id, t.name]))
  const rows: unknown[][] = [[...UNIT_COLUMNS]]
  for (const p of properties) {
    const base = [p.name, propertyTypeLabel(p.type), p.address, p.city, p.region ?? '']
    const mine = units.filter((u) => u.propertyId === p.id)
    if (!mine.length) rows.push([...base, '', '', '', '', '', '', '', ''])
    for (const u of mine)
      rows.push([
        ...base,
        u.name,
        (u.unitTypeId && typeName.get(u.unitTypeId)) || '',
        RENTAL_MODES.find((m) => m.value === u.rentalMode)?.label ?? u.rentalMode,
        u.rentalMode === 'long-term' ? amount(u.monthlyRent) : '',
        u.rentalMode === 'short-stay' ? amount(u.nightlyRate) : '',
        u.rentalMode === 'short-stay' ? u.maxGuests : '',
        AVAILABILITY.find((a) => a.value === u.availability)?.label ?? u.availability,
        u.notes ?? '',
      ])
  }
  return toCsv(rows)
}

export const UNITS_SAMPLE = toCsv([
  [...UNIT_COLUMNS],
  [
    'Asokwa Compound',
    'Compound house',
    'Plot 12, Asokwa',
    'Kumasi',
    'Ashanti',
    'Room 1',
    'Single room',
    'Long-term rent',
    '450',
    '',
    '',
    'Available',
    '',
  ],
  ['Asokwa Compound', '', '', '', '', 'Room 2', 'Chamber & hall', '', '800', '', '', '', 'Has a porch'],
  [
    'East Legon Flats',
    'Apartment building',
    '14 Lagos Ave',
    'Accra',
    'Greater Accra',
    'Flat A1',
    '',
    'Short stay (nightly)',
    '',
    '600',
    '2',
    '',
    '',
  ],
])

type PropertyBody = Omit<Property, 'id'>
type UnitBody = Omit<Unit, 'id'>
type PropertyRef = { id: number } | { key: string }

export type UnitsPlan = {
  error?: string
  preview: PreviewRow[]
  newProperties: { key: string; body: PropertyBody }[]
  propertyUpdates: { id: number; body: Partial<PropertyBody> }[]
  unitCreates: { property: PropertyRef; body: Omit<UnitBody, 'propertyId'> }[]
  unitUpdates: { id: number; body: Partial<UnitBody> }[]
  todo: number
}

export const planUnitsImport = (text: string, p: { properties: Property[]; units: Unit[]; unitTypes: UnitType[] }): UnitsPlan => {
  const out: UnitsPlan = { preview: [], newProperties: [], propertyUpdates: [], unitCreates: [], unitUpdates: [], todo: 0 }
  const { rows, error } = readTable(text, UNIT_HEADERS, ['property'], 'properties and units')
  if (error) return { ...out, error }
  const newProps = new Map<string, { key: string; body: PropertyBody }>()
  const propChanges = new Map<number, Partial<PropertyBody>>()
  const seenUnits = new Set<string>()

  for (const r of rows) {
    const label = [r.property, r.unit].filter(Boolean).join(' · ') || `Row ${r.line}`
    const skip = (detail: string) => out.preview.push({ line: r.line, label, action: 'skip', detail: `Row ${r.line}: ${detail}` })
    if (!r.property) {
      skip('needs the property’s name')
      continue
    }
    const type = pick(PROPERTY_TYPES, r.type, TYPE_WORDS)
    if (type === null) {
      skip(
        `“${r.type}” isn’t a property type (try ${PROPERTY_TYPES.slice(0, 3)
          .map((t) => t.label)
          .join(', ')}…)`
      )
      continue
    }
    // The property: an existing one, one this file already adds, or a new one.
    const existing = p.properties.find((x) => same(x.name, r.property))
    let ref: PropertyRef
    let propertyType: PropertyType
    const propNotes: string[] = []
    if (existing) {
      ref = { id: existing.id }
      propertyType = type ?? existing.type
      const change: Partial<PropertyBody> = { ...propChanges.get(existing.id) }
      if (type && type !== existing.type) change.type = type
      if (r.address && r.address !== existing.address) change.address = r.address
      if (r.city && r.city !== existing.city) change.city = r.city
      if (r.region && r.region !== (existing.region ?? '')) change.region = r.region
      if (Object.keys(change).length && !propChanges.has(existing.id))
        propNotes.push(`updates ${Object.keys(change).join(', ')} of ${existing.name}`)
      if (Object.keys(change).length) propChanges.set(existing.id, change)
    } else {
      const key = norm(r.property)
      let made = newProps.get(key)
      if (!made) {
        made = {
          key,
          body: {
            name: r.property,
            type: type ?? 'compound-house',
            address: r.address ?? '',
            city: r.city ?? '',
            ...(r.region ? { region: r.region } : {}),
          },
        }
        newProps.set(key, made)
        propNotes.push(`new ${propertyTypeLabel(made.body.type).toLowerCase()}`)
      }
      ref = { key }
      propertyType = made.body.type
    }

    if (!r.unit) {
      out.preview.push({
        line: r.line,
        label,
        action: propNotes.length ? (existing ? 'update' : 'create') : 'same',
        detail: propNotes.join('; ') || 'No change',
      })
      continue
    }
    if (propertyType === 'land') {
      skip(`${r.property} is land — it has no units`)
      continue
    }
    const unitKey = `${'id' in ref ? ref.id : ref.key}|${norm(r.unit)}`
    if (seenUnits.has(unitKey)) {
      skip(`${r.unit} is already further up the file`)
      continue
    }
    seenUnits.add(unitKey)

    const roomType = r.roomType ? p.unitTypes.find((t) => same(t.name, r.roomType)) : undefined
    const mode = pick(RENTAL_MODES, r.rentalMode, MODE_WORDS)
    const monthly = parseMoney(r.monthlyRent)
    const nightly = parseMoney(r.nightlyRate)
    const guests = r.maxGuests ? Number(r.maxGuests) : undefined
    const availability = pick(AVAILABILITY, r.availability, AVAILABILITY_WORDS)
    if (mode === null) {
      skip(`“${r.rentalMode}” isn’t a rental mode (Long-term rent or Short stay)`)
      continue
    }
    if (Number.isNaN(monthly) || Number.isNaN(nightly)) {
      skip('the rent isn’t a number')
      continue
    }
    if (guests !== undefined && !(Number.isInteger(guests) && guests >= 1)) {
      skip('max guests must be a whole number')
      continue
    }
    if (availability === null) {
      skip(`“${r.availability}” isn’t Available, Under maintenance or Unlisted`)
      continue
    }
    const notes: string[] = [...propNotes]
    if (r.roomType && !roomType) notes.push(`room type “${r.roomType}” not found — set it later`)

    const unit = 'id' in ref ? p.units.find((u) => u.propertyId === (ref as { id: number }).id && same(u.name, r.unit)) : undefined
    if (unit) {
      const change: Partial<UnitBody> = {}
      if (roomType && roomType.id !== unit.unitTypeId) change.unitTypeId = roomType.id
      if (mode && mode !== unit.rentalMode) change.rentalMode = mode
      if (monthly !== undefined && monthly !== unit.monthlyRent) change.monthlyRent = monthly
      if (nightly !== undefined && nightly !== unit.nightlyRate) change.nightlyRate = nightly
      if (guests !== undefined && guests !== unit.maxGuests) change.maxGuests = guests
      if (availability && availability !== unit.availability) change.availability = availability
      if (r.notes && r.notes !== (unit.notes ?? '')) change.notes = r.notes
      const keys = Object.keys(change)
      if (keys.length) out.unitUpdates.push({ id: unit.id, body: change })
      out.preview.push({
        line: r.line,
        label,
        action: keys.length || propNotes.length ? 'update' : 'same',
        detail:
          [keys.length ? `changes ${keys.map((k) => UNIT_LABELS[k] ?? k).join(', ')}` : '', ...notes].filter(Boolean).join('; ') ||
          'No change',
      })
      continue
    }
    const rentalMode = mode ?? roomType?.rentalMode ?? (propertyType === 'short-stay' ? 'short-stay' : 'long-term')
    const body: Omit<UnitBody, 'propertyId'> = {
      unitTypeId: roomType?.id ?? null,
      name: r.unit,
      rentalMode,
      monthlyRent: monthly ?? roomType?.defaultMonthlyRent ?? 0,
      nightlyRate: nightly ?? roomType?.defaultNightlyRate ?? 0,
      maxGuests: guests ?? roomType?.maxGuests ?? 2,
      availability: availability ?? 'available',
      ...(r.notes ? { notes: r.notes } : {}),
    }
    out.unitCreates.push({ property: ref, body })
    out.preview.push({
      line: r.line,
      label,
      action: 'create',
      detail: [rentalMode === 'long-term' ? `₵${amount(body.monthlyRent)}/month` : `₵${amount(body.nightlyRate)}/night`, ...notes].join(
        '; '
      ),
    })
  }

  out.newProperties = Array.from(newProps.values())
  out.propertyUpdates = Array.from(propChanges).map(([id, body]) => ({ id, body }))
  out.todo = out.newProperties.length + out.propertyUpdates.length + out.unitCreates.length + out.unitUpdates.length
  return out
}

const UNIT_LABELS: Record<string, string> = {
  unitTypeId: 'room type',
  rentalMode: 'rental mode',
  monthlyRent: 'rent',
  nightlyRate: 'nightly rate',
  maxGuests: 'guests',
  availability: 'availability',
  notes: 'notes',
}

export const runUnitsImport = async (plan: UnitsPlan, w: Writer): Promise<RunResult> => {
  const res: RunResult = { created: 0, updated: 0 }
  const ids = new Map<string, number>()
  for (const np of plan.newProperties) {
    ids.set(np.key, (await w.create('properties', np.body)).id)
    res.created++
  }
  for (const u of plan.propertyUpdates) {
    await w.update('properties', u.id, u.body)
    res.updated++
  }
  for (const c of plan.unitCreates) {
    const propertyId = 'id' in c.property ? c.property.id : ids.get(c.property.key)!
    await w.create('units', { ...c.body, propertyId })
    res.created++
  }
  for (const u of plan.unitUpdates) {
    await w.update('units', u.id, u.body)
    res.updated++
  }
  return res
}

// ── Tenants & tenancies ─────────────────────────────────────────────────────

export const TENANT_COLUMNS = [
  'name',
  'phone',
  'email',
  'idType',
  'idNumber',
  'occupation',
  'emergencyContactName',
  'emergencyContactPhone',
  'property',
  'unit',
  'moveIn',
  'leaseEnd',
  'monthlyRent',
  'paidEvery',
  'deposit',
  'advancePaid',
  'paymentMethod',
  'notes',
] as const

const TENANT_HEADERS: Record<string, string> = {
  name: 'name',
  fullname: 'name',
  tenant: 'name',
  tenantname: 'name',
  phone: 'phone',
  phonenumber: 'phone',
  mobile: 'phone',
  contact: 'phone',
  telephone: 'phone',
  email: 'email',
  idtype: 'idType',
  idnumber: 'idNumber',
  idno: 'idNumber',
  ghanacard: 'idNumber',
  occupation: 'occupation',
  job: 'occupation',
  work: 'occupation',
  emergencycontactname: 'emergencyContactName',
  emergencycontact: 'emergencyContactName',
  nextofkin: 'emergencyContactName',
  emergencycontactphone: 'emergencyContactPhone',
  emergencyphone: 'emergencyContactPhone',
  nextofkinphone: 'emergencyContactPhone',
  property: 'property',
  building: 'property',
  house: 'property',
  unit: 'unit',
  room: 'unit',
  flat: 'unit',
  movein: 'moveIn',
  moveindate: 'moveIn',
  start: 'moveIn',
  startdate: 'moveIn',
  leasestart: 'moveIn',
  leaseend: 'leaseEnd',
  enddate: 'leaseEnd',
  end: 'leaseEnd',
  monthlyrent: 'monthlyRent',
  rent: 'monthlyRent',
  rentpermonth: 'monthlyRent',
  paidevery: 'paidEvery',
  billingcycle: 'paidEvery',
  billingcyclemonths: 'paidEvery',
  advance: 'paidEvery',
  cycle: 'paidEvery',
  deposit: 'deposit',
  securitydeposit: 'deposit',
  advancepaid: 'advancePaid',
  amountpaid: 'advancePaid',
  paid: 'advancePaid',
  firstpayment: 'advancePaid',
  paymentmethod: 'paymentMethod',
  method: 'paymentMethod',
  notes: 'notes',
  note: 'notes',
}

// Each tenant's most relevant tenancy: current or upcoming, else the latest.
const tenancyOf = (tenantId: number, leases: Lease[], on: string) => {
  const mine = leases.filter((l) => l.tenantId === tenantId)
  return (
    mine.find((l) => leaseState(l, on) === 'active') ??
    mine.find((l) => leaseState(l, on) === 'upcoming') ??
    [...mine].sort((a, b) => (a.startDate < b.startDate ? 1 : -1))[0]
  )
}

export const tenantsToCsv = (p: { tenants: Tenant[]; leases: Lease[]; units: Unit[]; properties: Property[] }, on: string) => {
  const unitById = new Map(p.units.map((u) => [u.id, u]))
  const propertyById = new Map(p.properties.map((x) => [x.id, x]))
  const rows: unknown[][] = [[...TENANT_COLUMNS]]
  for (const t of [...p.tenants].sort((a, b) => a.fullName.localeCompare(b.fullName))) {
    const lease = tenancyOf(t.id, p.leases, on)
    const unit = lease ? unitById.get(lease.unitId) : undefined
    rows.push([
      t.fullName,
      t.phone,
      t.email ?? '',
      ID_TYPES.find((i) => i.value === t.idType)?.label ?? '',
      t.idNumber ?? '',
      t.occupation ?? '',
      t.emergencyContactName ?? '',
      t.emergencyContactPhone ?? '',
      unit ? (propertyById.get(unit.propertyId)?.name ?? '') : '',
      unit?.name ?? '',
      lease?.startDate ?? '',
      lease?.endDate ?? '',
      lease ? amount(lease.monthlyRent) : '',
      lease ? (BILLING_CYCLES.find((c) => c.value === lease.billingCycleMonths)?.label ?? lease.billingCycleMonths) : '',
      lease ? amount(lease.securityDeposit) : '',
      '',
      '',
      t.notes ?? '',
    ])
  }
  return toCsv(rows)
}

export const TENANTS_SAMPLE = toCsv([
  [...TENANT_COLUMNS],
  [
    'Ama Mensah',
    '024 412 3456',
    'ama@example.com',
    'Ghana Card',
    'GHA-712345678-9',
    'Nurse',
    'Kwame Mensah',
    '020 111 2222',
    'Asokwa Compound',
    'Room 1',
    '01/03/2025',
    '28/02/2026',
    '450',
    '1 year advance',
    '450',
    '5400',
    'Mobile money',
    '',
  ],
  [
    'Kofi Boateng',
    '055 987 6543',
    '',
    '',
    '',
    'Trader',
    '',
    '',
    'Asokwa Compound',
    'Room 2',
    '15/06/2025',
    '',
    '800',
    'Every 6 months',
    '0',
    '4800',
    'Cash',
    'Pays on the 15th',
  ],
  ['Esi Owusu', '027 555 0101', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Waiting for a room'],
])

type TenantBody = Omit<Tenant, 'id'>
type LeaseBody = Omit<Lease, 'id'>
type TenantRef = { id: number } | { key: string }

export type TenantsPlan = {
  error?: string
  preview: PreviewRow[]
  tenantCreates: { key: string; body: TenantBody }[]
  tenantUpdates: { id: number; body: Partial<TenantBody> }[]
  leaseCreates: { tenant: TenantRef; body: Omit<LeaseBody, 'tenantId'>; advance?: Omit<RentPayment, 'id' | 'leaseId'> }[]
  leaseUpdates: { id: number; body: Partial<LeaseBody> }[]
  todo: number
}

const TENANT_FIELDS = ['email', 'idType', 'idNumber', 'occupation', 'emergencyContactName', 'emergencyContactPhone', 'notes'] as const
const TENANT_LABELS: Record<string, string> = {
  fullName: 'name',
  phone: 'phone',
  email: 'email',
  idType: 'ID type',
  idNumber: 'ID number',
  occupation: 'occupation',
  emergencyContactName: 'emergency contact',
  emergencyContactPhone: 'emergency phone',
  notes: 'notes',
}
const LEASE_LABELS: Record<string, string> = {
  startDate: 'move-in',
  endDate: 'end date',
  monthlyRent: 'rent',
  billingCycleMonths: 'how often paid',
  securityDeposit: 'deposit',
}

export const planTenantsImport = (
  text: string,
  p: { tenants: Tenant[]; leases: Lease[]; units: Unit[]; properties: Property[]; payments: RentPayment[] },
  today: string
): TenantsPlan => {
  const out: TenantsPlan = { preview: [], tenantCreates: [], tenantUpdates: [], leaseCreates: [], leaseUpdates: [], todo: 0 }
  const { rows, error } = readTable(text, TENANT_HEADERS, ['name'], 'tenants')
  if (error) return { ...out, error }
  const byPhone = new Map(p.tenants.filter((t) => phoneKey(t.phone)).map((t) => [phoneKey(t.phone), t]))
  const made = new Map<string, string>() // phone key → new tenant key
  const tenantChanges = new Map<number, Partial<TenantBody>>()
  // Units this file moves someone into, so two rows can't fill the same one.
  const taken = new Map<number, string>()

  for (const r of rows) {
    const label = r.name || r.phone || `Row ${r.line}`
    const skip = (detail: string) => out.preview.push({ line: r.line, label, action: 'skip', detail: `Row ${r.line}: ${detail}` })
    if (!r.name) {
      skip('needs the tenant’s name')
      continue
    }
    const idType = pick(ID_TYPES, r.idType, ID_WORDS)
    if (idType === null) {
      skip(`“${r.idType}” isn’t an ID type (Ghana Card, Passport, Voter's ID…)`)
      continue
    }
    const fields: Partial<TenantBody> = {}
    for (const f of TENANT_FIELDS) if (f !== 'idType' && r[f]) (fields as Record<string, string>)[f] = r[f]
    if (idType) fields.idType = idType

    // Who: by phone number first, else by name.
    const key = phoneKey(r.phone)
    const sameName = p.tenants.filter((t) => same(t.fullName, r.name))
    const existing = (key && byPhone.get(key)) || (!key && sameName.length === 1 ? sameName[0] : undefined)
    let ref: TenantRef
    const notes: string[] = []
    let action: Action = 'same'
    if (existing) {
      ref = { id: existing.id }
      const change: Partial<TenantBody> = {}
      if (!same(existing.fullName, r.name)) change.fullName = r.name
      if (r.phone && phoneKey(existing.phone) !== key) change.phone = r.phone
      for (const [k, v] of Object.entries(fields))
        if (v !== ((existing as unknown as Record<string, unknown>)[k] ?? '')) (change as Record<string, unknown>)[k] = v
      const keys = Object.keys(change)
      if (keys.length) {
        tenantChanges.set(existing.id, { ...tenantChanges.get(existing.id), ...change })
        action = 'update'
        notes.push(`changes ${keys.map((k) => TENANT_LABELS[k] ?? k).join(', ')}`)
      }
    } else if (key && made.has(key)) {
      ref = { key: made.get(key)! }
    } else {
      if (!r.phone) {
        skip(sameName.length > 1 ? `more than one tenant is called ${r.name} — add their phone number` : 'needs a phone number')
        continue
      }
      const k = `t${r.line}`
      made.set(key, k)
      out.tenantCreates.push({ key: k, body: { fullName: r.name, phone: r.phone, ...fields } })
      ref = { key: k }
      action = 'create'
      notes.push('new tenant')
    }

    // Their tenancy, when a unit is named.
    const found = findUnit(r.property ?? '', r.unit ?? '', p.units, p.properties)
    const tenancyCells = ['moveIn', 'leaseEnd', 'monthlyRent', 'paidEvery', 'deposit', 'advancePaid'].some((c) => r[c])
    if (found.problem) notes.push(`not moved in: ${found.problem}`)
    else if (!found.unit && tenancyCells) notes.push('not moved in: name the unit')
    if (found.unit) {
      const unit = found.unit
      const start = parseDay(r.moveIn)
      const end = parseDay(r.leaseEnd)
      const rent = parseMoney(r.monthlyRent)
      const cycle = parseCycle(r.paidEvery)
      const deposit = parseMoney(r.deposit)
      const advance = parseMoney(r.advancePaid)
      const method = pick(PAYMENT_METHODS, r.paymentMethod, METHOD_WORDS)
      const bad =
        start === null
          ? `“${r.moveIn}” isn’t a date`
          : end === null
            ? `“${r.leaseEnd}” isn’t a date`
            : Number.isNaN(rent) || Number.isNaN(deposit) || Number.isNaN(advance)
              ? 'an amount isn’t a number'
              : cycle === null
                ? `“${r.paidEvery}” isn’t how often they pay (e.g. Monthly, 1 year advance, 6)`
                : method === null
                  ? `“${r.paymentMethod}” isn’t Cash, Mobile money or Bank transfer`
                  : start && end && end <= start
                    ? 'the lease ends before it starts'
                    : null
      const lease =
        'id' in ref
          ? p.leases.find((l) => l.tenantId === (ref as { id: number }).id && l.unitId === unit.id && leaseState(l, today) !== 'ended')
          : undefined
      if (bad) notes.push(`not moved in: ${bad}`)
      else if (lease) {
        const change: Partial<LeaseBody> = {}
        if (start && start !== lease.startDate) change.startDate = start
        if (end && end !== lease.endDate) change.endDate = end
        if (rent !== undefined && rent !== lease.monthlyRent) change.monthlyRent = rent
        if (cycle && cycle !== lease.billingCycleMonths) change.billingCycleMonths = cycle
        if (deposit !== undefined && deposit !== lease.securityDeposit) change.securityDeposit = deposit
        const keys = Object.keys(change)
        if (keys.length) {
          out.leaseUpdates.push({ id: lease.id, body: change })
          if (action === 'same') action = 'update'
          notes.push(`tenancy: changes ${keys.map((k) => LEASE_LABELS[k]).join(', ')}`)
        }
      } else if (unit.rentalMode === 'short-stay') notes.push(`not moved in: ${unit.name} is a short-stay unit`)
      else if (!start) notes.push('not moved in: needs a move-in date')
      else {
        const holder = p.leases.find((l) => l.unitId === unit.id && leaseState(l, today) !== 'ended')
        const monthlyRent = rent ?? unit.monthlyRent
        if (holder)
          notes.push(
            `not moved in: ${unit.name} is already let to ${p.tenants.find((t) => t.id === holder.tenantId)?.fullName ?? 'someone'}`
          )
        else if (taken.has(unit.id)) notes.push(`not moved in: ${unit.name} is already given to ${taken.get(unit.id)} further up`)
        else if (!(monthlyRent > 0)) notes.push('not moved in: needs the monthly rent')
        else {
          taken.set(unit.id, r.name)
          out.leaseCreates.push({
            tenant: ref,
            body: {
              unitId: unit.id,
              startDate: start,
              ...(end ? { endDate: end } : {}),
              monthlyRent,
              billingCycleMonths: cycle ?? 12,
              securityDeposit: deposit ?? 0,
            },
            ...(advance
              ? {
                  advance: {
                    amount: advance,
                    paidOn: start <= today ? start : today,
                    method: method ?? 'cash',
                    note: 'Advance at move-in',
                  },
                }
              : {}),
          })
          if (action === 'same') action = 'create'
          notes.push(`moves into ${unit.name} from ${start}, ₵${amount(monthlyRent)}/month${advance ? `, ₵${amount(advance)} paid` : ''}`)
        }
      }
    }
    // A row whose only news is that it couldn't move someone in.
    if (action === 'same' && notes.some((n) => n.startsWith('not moved in'))) {
      out.preview.push({ line: r.line, label, action: 'skip', detail: `Row ${r.line}: ${notes.join('; ')}` })
      continue
    }
    out.preview.push({ line: r.line, label, action, detail: notes.join('; ') || 'No change' })
  }

  out.tenantUpdates = Array.from(tenantChanges).map(([id, body]) => ({ id, body }))
  out.todo = out.tenantCreates.length + out.tenantUpdates.length + out.leaseCreates.length + out.leaseUpdates.length
  return out
}

export const runTenantsImport = async (plan: TenantsPlan, w: Writer): Promise<RunResult> => {
  const res: RunResult = { created: 0, updated: 0 }
  const ids = new Map<string, number>()
  for (const t of plan.tenantCreates) {
    ids.set(t.key, (await w.create('tenants', t.body)).id)
    res.created++
  }
  for (const t of plan.tenantUpdates) {
    await w.update('tenants', t.id, t.body)
    res.updated++
  }
  for (const l of plan.leaseCreates) {
    const tenantId = 'id' in l.tenant ? l.tenant.id : ids.get(l.tenant.key)!
    const lease = await w.create('leases', { ...l.body, tenantId })
    res.created++
    if (l.advance) await w.create('payments', { ...l.advance, leaseId: lease.id })
  }
  for (const l of plan.leaseUpdates) {
    await w.update('leases', l.id, l.body)
    res.updated++
  }
  return res
}

// ── Rent payments ───────────────────────────────────────────────────────────

export const PAYMENT_COLUMNS = ['paidOn', 'tenant', 'phone', 'property', 'unit', 'amount', 'method', 'reference', 'note'] as const

const PAYMENT_HEADERS: Record<string, string> = {
  paidon: 'paidOn',
  date: 'paidOn',
  datepaid: 'paidOn',
  paymentdate: 'paidOn',
  tenant: 'tenant',
  name: 'tenant',
  tenantname: 'tenant',
  paidby: 'tenant',
  phone: 'phone',
  phonenumber: 'phone',
  mobile: 'phone',
  property: 'property',
  building: 'property',
  unit: 'unit',
  room: 'unit',
  flat: 'unit',
  amount: 'amount',
  amountpaid: 'amount',
  paid: 'amount',
  method: 'method',
  paymentmethod: 'method',
  reference: 'reference',
  ref: 'reference',
  transactionid: 'reference',
  receipt: 'reference',
  note: 'note',
  notes: 'note',
}

export const paymentsToCsv = (p: {
  payments: RentPayment[]
  leases: Lease[]
  tenants: Tenant[]
  units: Unit[]
  properties: Property[]
}) => {
  const leaseById = new Map(p.leases.map((l) => [l.id, l]))
  const tenantById = new Map(p.tenants.map((t) => [t.id, t]))
  const unitById = new Map(p.units.map((u) => [u.id, u]))
  const propertyById = new Map(p.properties.map((x) => [x.id, x]))
  const rows: unknown[][] = [[...PAYMENT_COLUMNS]]
  for (const pay of [...p.payments].sort((a, b) => (a.paidOn < b.paidOn ? 1 : -1))) {
    const lease = leaseById.get(pay.leaseId)
    const tenant = lease ? tenantById.get(lease.tenantId) : undefined
    const unit = lease ? unitById.get(lease.unitId) : undefined
    rows.push([
      pay.paidOn,
      tenant?.fullName ?? '',
      tenant?.phone ?? '',
      unit ? (propertyById.get(unit.propertyId)?.name ?? '') : '',
      unit?.name ?? '',
      amount(pay.amount),
      paymentMethodLabel(pay.method),
      pay.reference ?? '',
      pay.note ?? '',
    ])
  }
  return toCsv(rows)
}

export const PAYMENTS_SAMPLE = toCsv([
  [...PAYMENT_COLUMNS],
  ['01/03/2025', 'Ama Mensah', '024 412 3456', 'Asokwa Compound', 'Room 1', '5400', 'Mobile money', 'MP250301.1234', 'One year'],
  ['15/06/2025', 'Kofi Boateng', '055 987 6543', '', 'Room 2', '4800', 'Cash', '', ''],
])

export type PaymentsPlan = { error?: string; preview: PreviewRow[]; creates: Omit<RentPayment, 'id'>[]; todo: number }

export const planPaymentsImport = (
  text: string,
  p: { payments: RentPayment[]; leases: Lease[]; tenants: Tenant[]; units: Unit[]; properties: Property[] },
  today: string
): PaymentsPlan => {
  const out: PaymentsPlan = { preview: [], creates: [], todo: 0 }
  const { rows, error } = readTable(text, PAYMENT_HEADERS, ['amount'], 'rent payments')
  if (error) return { ...out, error }
  const seen = new Set(p.payments.map((x) => `${x.leaseId}|${x.paidOn}|${x.amount}`))

  for (const r of rows) {
    const label = r.tenant || r.phone || `Row ${r.line}`
    const skip = (detail: string) => out.preview.push({ line: r.line, label, action: 'skip', detail: `Row ${r.line}: ${detail}` })
    const money = parseMoney(r.amount)
    const paidOn = parseDay(r.paidOn)
    const method = pick(PAYMENT_METHODS, r.method, METHOD_WORDS)
    if (!r.tenant && !r.phone) {
      skip('needs the tenant’s name or phone')
      continue
    }
    if (money === undefined || Number.isNaN(money) || money <= 0) {
      skip(r.amount ? `“${r.amount}” isn’t an amount` : 'needs the amount')
      continue
    }
    if (!paidOn) {
      skip(paidOn === null ? `“${r.paidOn}” isn’t a date` : 'needs the date it was paid')
      continue
    }
    if (paidOn > today) {
      skip('the date is in the future')
      continue
    }
    if (method === null) {
      skip(`“${r.method}” isn’t Cash, Mobile money or Bank transfer`)
      continue
    }
    const key = phoneKey(r.phone)
    const byName = p.tenants.filter((t) => same(t.fullName, r.tenant))
    const tenant = (key && p.tenants.find((t) => phoneKey(t.phone) === key)) || (byName.length === 1 ? byName[0] : undefined)
    if (!tenant) {
      skip(
        byName.length > 1
          ? `more than one tenant is called ${r.tenant} — add their phone number`
          : `no tenant ${r.tenant || r.phone} — import them on Tenants first`
      )
      continue
    }
    let leases = p.leases.filter((l) => l.tenantId === tenant.id)
    if (r.unit) {
      const found = findUnit(r.property ?? '', r.unit, p.units, p.properties)
      if (found.problem) {
        skip(found.problem)
        continue
      }
      leases = leases.filter((l) => l.unitId === found.unit!.id)
    }
    // The tenancy the money was for: the one running on the day it was paid.
    const onDay = leases.filter((l) => l.startDate <= paidOn && (!l.terminatedOn || paidOn <= l.terminatedOn))
    const current = leases.filter((l) => leaseState(l, today) !== 'ended')
    const candidates = onDay.length ? onDay : current.length ? current : leases
    if (!candidates.length) {
      skip(`${tenant.fullName} has no tenancy${r.unit ? ` in ${r.unit}` : ''} — move them in first`)
      continue
    }
    if (candidates.length > 1) {
      skip(`${tenant.fullName} rents more than one unit — add the unit`)
      continue
    }
    const lease = candidates[0]
    const dup = `${lease.id}|${paidOn}|${money}`
    if (seen.has(dup)) {
      out.preview.push({
        line: r.line,
        label: tenant.fullName,
        action: 'same',
        detail: `₵${amount(money)} on ${paidOn} is already recorded`,
      })
      continue
    }
    seen.add(dup)
    out.creates.push({
      leaseId: lease.id,
      amount: money,
      paidOn,
      method: method ?? 'cash',
      ...(r.reference ? { reference: r.reference } : {}),
      ...(r.note ? { note: r.note } : {}),
    })
    const unit = p.units.find((u) => u.id === lease.unitId)
    out.preview.push({
      line: r.line,
      label: tenant.fullName,
      action: 'create',
      detail: `₵${amount(money)} on ${paidOn}${unit ? ` · ${unit.name}` : ''}`,
    })
  }
  out.todo = out.creates.length
  return out
}

export const runPaymentsImport = async (plan: PaymentsPlan, w: Writer): Promise<RunResult> => {
  for (const c of plan.creates) await w.create('payments', c)
  return { created: plan.creates.length, updated: 0 }
}

// "Asokwa Compound" → "asokwa-compound-tenants-2025-03-01.csv"
export const csvName = (what: string, on: string) =>
  `${what
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}-${on}.csv`
