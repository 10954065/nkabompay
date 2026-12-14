import initSqlJs from 'sql.js';
import { setDatabase } from '../db/core';
import { createDemoDatabase } from '../db/seed/index';
import { setClock } from '../lib/clock';

/** The moment every service test treats as "now": a Monday morning in Accra. */
export const SEEDED_AT = new Date('2026-12-14T10:42:00.000Z');
export const ASANTEWAA = 10482;

/** A fresh in-memory copy of the demo data, with the clock pinned to SEEDED_AT. */
export async function openDemoDatabase(at: Date = SEEDED_AT): Promise<void> {
  const SQL = await initSqlJs();
  setDatabase(new SQL.Database());
  await createDemoDatabase(at);
  // The seed releases the clock when it finishes, so pin it afterwards.
  setClock(() => at);
}

/** Seeded team members of Asantewaa Kitchen, with their user ids in the demo data. */
export const OWNER = { userId: 9, name: 'Akosua Mensah', membership: { role: 'owner' as const, outlet_id: null } };
export const SECOND_OWNER = { userId: 10, name: 'Kwabena Mensah', membership: { role: 'owner' as const, outlet_id: null } };
export const FINANCE = { userId: 11, name: 'Ama Kyei', membership: { role: 'finance' as const, outlet_id: null } };
export const ACCOUNTANT = { userId: 14, name: 'K. Ofori & Associates', membership: { role: 'accountant' as const, outlet_id: null } };
export const DEVELOPER = { userId: 15, name: 'Kwesi Owusu', membership: { role: 'developer' as const, outlet_id: null } };
