// Real estate to and from spreadsheets: properties & units, tenants &
// tenancies, rent payments (real-estate/_logics/spreadsheet.ts).
import {
  parseCycle,
  parseDay,
  parseMoney,
  paymentsToCsv,
  phoneKey,
  planPaymentsImport,
  planTenantsImport,
  planUnitsImport,
  runPaymentsImport,
  runTenantsImport,
  runUnitsImport,
  tenantsToCsv,
  TENANTS_SAMPLE,
  unitsToCsv,
  UNITS_SAMPLE,
  PAYMENTS_SAMPLE,
  type Writer,
} from '@/app/[locale]/(real-estate)/real-estate/_logics/spreadsheet'
import { ALL_SHARED } from '@/app/[locale]/(real-estate)/real-estate/_logics/constants'
import type { Lease, Property, RentPayment, Tenant, Unit, UnitType } from '@/app/[locale]/(real-estate)/real-estate/_logics/types'

const TODAY = '2025-09-01'

const portfolio = () => {
  const unitTypes: UnitType[] = [
    {
      id: 1,
      name: 'Single room',
      bedrooms: 1,
      livingRooms: 0,
      facilities: ALL_SHARED,
      amenities: [],
      rentalMode: 'long-term',
      defaultMonthlyRent: 450,
      defaultNightlyRate: 0,
      maxGuests: 1,
    },
  ]
  const properties: Property[] = [{ id: 10, name: 'Asokwa Compound', type: 'compound-house', address: 'Plot 12', city: 'Kumasi' }]
  const units: Unit[] = [
    {
      id: 100,
      propertyId: 10,
      unitTypeId: 1,
      name: 'Room 1',
      rentalMode: 'long-term',
      monthlyRent: 450,
      nightlyRate: 0,
      maxGuests: 1,
      availability: 'available',
    },
    {
      id: 101,
      propertyId: 10,
      unitTypeId: 1,
      name: 'Room 2',
      rentalMode: 'long-term',
      monthlyRent: 500,
      nightlyRate: 0,
      maxGuests: 1,
      availability: 'available',
    },
    {
      id: 102,
      propertyId: 10,
      unitTypeId: null,
      name: 'Guest flat',
      rentalMode: 'short-stay',
      monthlyRent: 0,
      nightlyRate: 300,
      maxGuests: 2,
      availability: 'available',
    },
  ]
  const tenants: Tenant[] = [{ id: 1000, fullName: 'Ama Mensah', phone: '024 412 3456', occupation: 'Nurse' }]
  const leases: Lease[] = [
    { id: 5000, unitId: 100, tenantId: 1000, startDate: '2025-03-01', monthlyRent: 450, billingCycleMonths: 12, securityDeposit: 450 },
  ]
  const payments: RentPayment[] = [{ id: 7000, leaseId: 5000, amount: 5400, paidOn: '2025-03-01', method: 'momo', reference: 'MP1' }]
  return { unitTypes, properties, units, tenants, leases, payments }
}

// A writer that remembers what was saved and hands out ids.
const recorder = () => {
  let id = 90000
  const calls: { op: string; r: string; id?: number; body: any }[] = []
  const w: Writer = {
    create: async (r, body) => {
      calls.push({ op: 'create', r, body })
      return { ...(body as object), id: ++id } as any
    },
    update: async (r, rid, body) => {
      calls.push({ op: 'update', r, id: rid, body })
      return { ...(body as object), id: rid } as any
    },
  }
  return { w, calls }
}

describe('reading cells', () => {
  it('dates the way people type them (day first), money, how often rent is paid, phone numbers', () => {
    expect(parseDay('2025-03-01')).toBe('2025-03-01')
    expect(parseDay('01/03/2025')).toBe('2025-03-01')
    expect(parseDay('1.3.25')).toBe('2025-03-01')
    expect(parseDay('1 Mar 2025')).toBe('2025-03-01')
    expect(parseDay('March 1, 2025')).toBe('2025-03-01')
    expect(parseDay('45717')).toBe('2025-03-01')
    expect(parseDay('31/02/2025')).toBeNull()
    expect(parseDay('soon')).toBeNull()
    expect(parseDay('')).toBeUndefined()
    expect(parseMoney('₵1,200.50')).toBe(1200.5)
    expect(parseMoney('GHS 450')).toBe(450)
    expect(parseMoney('-5')).toBeNaN()
    expect(parseCycle('1 year advance')).toBe(12)
    expect(parseCycle('2 years advance')).toBe(24)
    expect(parseCycle('Monthly')).toBe(1)
    expect(parseCycle('Every 6 months')).toBe(6)
    expect(parseCycle('whenever')).toBeNull()
    expect(phoneKey('+233 24 412 3456')).toBe(phoneKey('024 412 3456'))
  })

  it('a file without the needed header is explained, not guessed', () => {
    expect(planTenantsImport('Ama,024 412 3456', portfolio(), TODAY).error).toMatch(/needs name/)
    expect(planPaymentsImport('', portfolio(), TODAY).error).toBe('There’s nothing in it')
  })
})

describe('properties & units', () => {
  it('export → import back changes nothing', () => {
    const p = portfolio()
    const plan = planUnitsImport(unitsToCsv(p.properties, p.units, p.unitTypes), p)
    expect(plan.todo).toBe(0)
    expect(plan.preview.map((r) => r.action)).toEqual(['same', 'same', 'same'])
  })

  it('adds a new property once with its units, updates changed units, and saves properties first', async () => {
    const p = portfolio()
    const csv = [
      'Property,Type,City,Unit,Room type,Monthly rent,Status',
      'Asokwa Compound,,,Room 2,,550,Under maintenance',
      'Asokwa Compound,,,Room 3,Single room,,',
      'East Legon Flats,Apartment building,Accra,Flat A1,,1200,',
      'East Legon Flats,,,Flat A2,Penthouse,1500,',
      'East Legon Flats,,,Flat A2,,1500,',
      'Plot 7,Land,Tema,,,,',
      'Plot 7,,,Shed,,,',
    ].join('\n')
    const plan = planUnitsImport(csv, p)
    expect(plan.preview.map((r) => r.action)).toEqual(['update', 'create', 'create', 'create', 'skip', 'create', 'skip'])
    expect(plan.preview[0].detail).toBe('changes rent, availability')
    expect(plan.preview[1].detail).toMatch(/₵450\/month/) // the room type's rent
    expect(plan.preview[3].detail).toMatch(/room type “Penthouse” not found/)
    expect(plan.preview[4].detail).toMatch(/already further up/)
    expect(plan.preview[6].detail).toMatch(/is land/)
    expect(plan.newProperties.map((x) => x.body.name)).toEqual(['East Legon Flats', 'Plot 7'])

    const { w, calls } = recorder()
    expect(await runUnitsImport(plan, w)).toEqual({ created: 5, updated: 1 })
    expect(calls.map((c) => `${c.op} ${c.r}`)).toEqual([
      'create properties',
      'create properties',
      'create units',
      'create units',
      'create units',
      'update units',
    ])
    // New units point at the property created a moment before.
    expect(calls[3].body).toMatchObject({ name: 'Flat A1', propertyId: 90001, monthlyRent: 1200 })
    expect(calls[5]).toMatchObject({ id: 101, body: { monthlyRent: 550, availability: 'maintenance' } })
  })

  it('the sample file reads cleanly', () => {
    const plan = planUnitsImport(UNITS_SAMPLE, { properties: [], units: [], unitTypes: [] })
    expect(plan.preview.every((r) => r.action === 'create')).toBe(true)
    expect(plan.newProperties).toHaveLength(2)
  })
})

describe('tenants & tenancies', () => {
  it('export → import back changes nothing', () => {
    const p = portfolio()
    const plan = planTenantsImport(tenantsToCsv(p, TODAY), p, TODAY)
    expect(plan.todo).toBe(0)
    expect(plan.preview).toEqual([{ line: 2, label: 'Ama Mensah', action: 'same', detail: 'No change' }])
  })

  it('moves new tenants in with the advance they paid, like “Move tenant in”', async () => {
    const p = portfolio()
    const csv = [
      'Name,Phone,Unit,Move in,Rent,Paid every,Deposit,Advance paid,Method',
      'Kofi Boateng,055 987 6543,Room 2,15/06/2025,,Every 6 months,0,3000,MoMo',
      'Esi Owusu,027 555 0101,,,,,,,',
    ].join('\n')
    const plan = planTenantsImport(csv, p, TODAY)
    expect(plan.preview.map((r) => r.action)).toEqual(['create', 'create'])
    expect(plan.preview[0].detail).toBe('new tenant; moves into Room 2 from 2025-06-15, ₵500/month, ₵3000 paid')
    const { w, calls } = recorder()
    expect(await runTenantsImport(plan, w)).toEqual({ created: 3, updated: 0 })
    expect(calls.map((c) => `${c.op} ${c.r}`)).toEqual(['create tenants', 'create tenants', 'create leases', 'create payments'])
    expect(calls[2].body).toEqual({
      unitId: 101,
      tenantId: 90001,
      startDate: '2025-06-15',
      monthlyRent: 500,
      billingCycleMonths: 6,
      securityDeposit: 0,
    })
    expect(calls[3].body).toEqual({ leaseId: 90003, amount: 3000, paidOn: '2025-06-15', method: 'momo', note: 'Advance at move-in' })
  })

  it('matches existing tenants by phone (either way of writing it) and updates only what changed', () => {
    const p = portfolio()
    const csv =
      'name,phone,occupation,email,unit,monthlyRent,paidEvery\nAma Mensah,+233 24 412 3456,Midwife,ama@x.com,Room 1,500,1 year advance'
    const plan = planTenantsImport(csv, p, TODAY)
    expect(plan.preview[0].action).toBe('update')
    expect(plan.preview[0].detail).toBe('changes email, occupation; tenancy: changes rent')
    expect(plan.tenantUpdates).toEqual([{ id: 1000, body: { email: 'ama@x.com', occupation: 'Midwife' } }])
    expect(plan.leaseUpdates).toEqual([{ id: 5000, body: { monthlyRent: 500 } }])
  })

  it('never double-lets a unit, and says why', () => {
    const p = portfolio()
    const csv = [
      'name,phone,unit,moveIn',
      'Yaw Asante,020 000 0001,Room 1,01/08/2025', // Ama rents it
      'Abena Ofori,020 000 0002,Room 2,01/08/2025',
      'Kwesi Arthur,020 000 0003,Room 2,01/08/2025', // given to Abena just above
      'Akua Donkor,020 000 0004,Guest flat,01/08/2025',
      'Nana Yeboah,020 000 0005,Room 9,01/08/2025',
      'Efua Sam,020 000 0006,Room 2,',
      'No Phone,,,',
    ].join('\n')
    const plan = planTenantsImport(csv, p, TODAY)
    const d = plan.preview.map((r) => `${r.action}: ${r.detail}`)
    expect(d[0]).toMatch(/^create: new tenant; not moved in: Room 1 is already let to Ama Mensah/)
    expect(d[1]).toMatch(/^create: new tenant; moves into Room 2/)
    expect(d[2]).toMatch(/not moved in: Room 2 is already given to Abena Ofori further up/)
    expect(d[3]).toMatch(/Guest flat is a short-stay unit/)
    expect(d[4]).toMatch(/no unit called “Room 9”/)
    expect(d[5]).toMatch(/needs a move-in date/)
    expect(d[6]).toBe('skip: Row 8: needs a phone number')
    expect(plan.leaseCreates).toHaveLength(1)
  })

  it('the same new tenant twice in a file is one tenant', () => {
    const csv = 'name,phone\nKofi,055 987 6543\nKofi B.,0559876543'
    const plan = planTenantsImport(csv, portfolio(), TODAY)
    expect(plan.tenantCreates).toHaveLength(1)
  })

  it('the sample file reads cleanly against its own units', () => {
    const p = portfolio()
    p.tenants = []
    p.leases = []
    const plan = planTenantsImport(TENANTS_SAMPLE, p, TODAY)
    expect(plan.tenantCreates).toHaveLength(3)
    expect(plan.leaseCreates).toHaveLength(2)
    expect(plan.leaseCreates[0].body).toMatchObject({ startDate: '2025-03-01', endDate: '2026-02-28', billingCycleMonths: 12 })
  })
})

describe('rent payments', () => {
  it('export → import back records nothing twice', () => {
    const p = portfolio()
    const plan = planPaymentsImport(paymentsToCsv(p), p, TODAY)
    expect(plan.todo).toBe(0)
    expect(plan.preview[0]).toMatchObject({ action: 'same', detail: '₵5400 on 2025-03-01 is already recorded' })
  })

  it('finds the tenancy from the name or phone, and says what it can’t place', async () => {
    const p = portfolio()
    const csv = [
      'Date,Tenant,Phone,Amount,Method,Reference',
      '01/08/2025,Ama Mensah,,450,Cash,R-9',
      '02/08/2025,,0244123456,450,,',
      '02/08/2025,,0244123456,450,,', // the same payment twice in the file
      '03/08/2025,Kojo Nobody,,450,,',
      '04/08/2025,Ama Mensah,,abc,,',
      '01/12/2025,Ama Mensah,,450,,',
      '05/08/2025,Ama Mensah,,450,Cheque please,',
    ].join('\n')
    const plan = planPaymentsImport(csv, p, TODAY)
    expect(plan.preview.map((r) => r.action)).toEqual(['create', 'create', 'same', 'skip', 'skip', 'skip', 'skip'])
    expect(plan.preview[3].detail).toMatch(/no tenant Kojo Nobody — import them on Tenants first/)
    expect(plan.preview[5].detail).toMatch(/in the future/)
    const { w, calls } = recorder()
    expect(await runPaymentsImport(plan, w)).toEqual({ created: 2, updated: 0 })
    expect(calls[0].body).toEqual({ leaseId: 5000, amount: 450, paidOn: '2025-08-01', method: 'cash', reference: 'R-9' })
  })

  it('asks for the unit when the tenant rents two', () => {
    const p = portfolio()
    p.leases.push({
      id: 5001,
      unitId: 101,
      tenantId: 1000,
      startDate: '2025-04-01',
      monthlyRent: 500,
      billingCycleMonths: 1,
      securityDeposit: 0,
    })
    expect(planPaymentsImport('tenant,amount,paidOn\nAma Mensah,500,01/08/2025', p, TODAY).preview[0].detail).toMatch(
      /rents more than one unit/
    )
    const plan = planPaymentsImport('tenant,unit,amount,paidOn\nAma Mensah,Room 2,500,01/08/2025', p, TODAY)
    expect(plan.creates[0].leaseId).toBe(5001)
  })

  it('the sample file reads cleanly once its tenants are in', () => {
    const p = portfolio()
    p.tenants.push({ id: 1001, fullName: 'Kofi Boateng', phone: '055 987 6543' })
    p.leases.push({
      id: 5001,
      unitId: 101,
      tenantId: 1001,
      startDate: '2025-06-15',
      monthlyRent: 800,
      billingCycleMonths: 6,
      securityDeposit: 0,
    })
    const plan = planPaymentsImport(PAYMENTS_SAMPLE, p, TODAY)
    // Ama's ₵5400 on 1 March is already recorded; Kofi's is new.
    expect(plan.preview.map((r) => r.action)).toEqual(['same', 'create'])
  })
})
