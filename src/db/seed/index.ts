import { applySchema, setMeta, transaction } from '../core';
import { MINUTE, addDays, iso, startOfDay } from '../../lib/dates';
import { setClock } from '../../lib/clock';
import { hashPassword, newSalt } from '../../lib/crypto';
import { Random } from '../../lib/random';
import { DEMO_PASSWORD } from '../../services/auth';
import { runSettlementCycle } from '../../services/settlements';
import { FOOD_HOURS, RETAIL_HOURS, TxnWriter, finaliseCustomers, generateActivity } from './activity';
import type { ActivityProfile, FixedCustomer } from './activity';
import { seedDeveloperData } from './developers';
import { seedOnboardingHistory } from './onboardingHistory';
import { seedAsantewaa, seedOnboardingQueue, seedOtherLiveMerchants, seedStaff } from './merchants';
import type { Credential, SeedContext } from './merchants';
import {
  DESIGN_MOMENT_MINUTES, DESIGN_MOMENT_VOLUME, linkCaseAuthors, seedDecisions, seedDesignMoments, seedIncidents, seedNotices, seedRefundsAndDispute, seedSettlementDifferences, seedSupportCases, seedTeamRequests,
} from './operations';
import { seedReferenceData } from './reference';
import { DEMO_ACCOUNTS } from './accounts';

export { DEMO_ACCOUNTS };


const SEED = 20_261_214;

const ASANTEWAA_REGULARS: FixedCustomer[] = [
  { name: 'Kwame Boateng', channel: 'momo_mtn', contact: '0244824417', email: 'kwame.boateng@gmail.com', outlet: 'East Legon', window: 'regular' },
  { name: 'Ama Owusu', channel: 'card_visa', contact: '4123998877660921', email: 'ama.owusu@yahoo.com', outlet: 'Osu', window: 'regular' },
  { name: 'Yaw Asante', channel: 'momo_telecel', contact: '0201238862', email: null, outlet: 'Kumasi · Adum', window: 'explicit' },
  { name: 'Efua Addo', channel: 'momo_mtn', contact: '0541112093', email: 'efua.addo@gmail.com', outlet: 'East Legon', window: 'regular' },
  { name: 'Kofi Danso', channel: 'bank_transfer', contact: '1442003310', email: 'kofi@dansoevents.com.gh', outlet: 'Osu', window: 'regular' },
  { name: 'Abena Ofori', channel: 'momo_at', contact: '0267745520', email: null, outlet: 'East Legon', window: 'regular' },
  { name: 'Nana Agyei', channel: 'card_mastercard', contact: '5412883310047781', email: 'nana.agyei@outlook.com', outlet: 'Kumasi · Adum', window: 'new' },
  { name: 'Esi Quaye', channel: 'momo_mtn', contact: '0249981204', email: null, outlet: 'Osu', window: 'regular' },
  { name: 'Kojo Badu', channel: 'momo_telecel', contact: '0509917733', email: null, outlet: 'East Legon', window: 'regular' },
  { name: 'Adwoa Sarpong', channel: 'momo_mtn', contact: '0551243378', email: 'adwoa.sarpong@gmail.com', outlet: 'Kumasi · Adum', window: 'regular' },
  { name: 'Akua Frimpong', channel: 'momo_mtn', contact: '0244550912', email: null, outlet: 'East Legon', window: 'lapsed' },
  { name: 'Kojo Mensah', channel: 'momo_telecel', contact: '0207731145', email: null, outlet: 'Osu', window: 'lapsed' },
];

async function demoCredentials(): Promise<Map<string, Credential>> {
  const entries = await Promise.all(
    DEMO_ACCOUNTS.map(async (account) => {
      const salt = newSalt();
      return [account.email, { salt, hash: await hashPassword(DEMO_PASSWORD, salt) }] as const;
    }),
  );
  return new Map(entries);
}

/** Replays the daily settlement cycle so history has paid batches on the right days. */
function replaySettlements(at: Date, days: number): void {
  const today = startOfDay(at);
  for (let d = days; d >= 1; d--) {
    runSettlementCycle(new Date(addDays(today, -d).getTime() + 30 * MINUTE), { sendNotices: false });
  }
  runSettlementCycle(at, { sendNotices: false });
}

/**
 * Builds a complete demo database relative to `at`: reference data, staff,
 * merchants, two months of payments, settlements, cases and developer data.
 * The schema must already be applied to an empty database.
 */
export async function seedDatabase(at: Date = new Date()): Promise<void> {
  const credentials = await demoCredentials();
  const rnd = new Random(SEED);
  const ctx: SeedContext = { at, rnd, credentials, staffIds: new Map() };
  const historyDays = 62;
  setClock(() => at);
  try {
    transaction(() => {
      seedReferenceData();
      seedStaff(ctx);
      const asantewaa = seedAsantewaa(ctx);
      const others = seedOtherLiveMerchants(ctx);
      seedOnboardingQueue(ctx);
      const incident = seedIncidents(at);

      const writer = new TxnWriter(rnd);
      const profiles: ActivityProfile[] = [
        {
          merchant: asantewaa, days: historyDays, perDay: 160, customers: 1400, hours: FOOD_HOURS, fixed: ASANTEWAA_REGULARS,
          reserved: { minutes: DESIGN_MOMENT_MINUTES, amount: DESIGN_MOMENT_VOLUME },
          mix: [['momo_mtn', 54], ['momo_telecel', 16], ['momo_at', 7], ['card_visa', 14], ['card_mastercard', 6], ['bank_transfer', 3]],
          tickets: { momo: [20, 450], card: [60, 1200], bank: [250, 2500] },
        },
        {
          merchant: others[0], days: 35, perDay: 45, customers: 600, hours: FOOD_HOURS,
          mix: [['momo_mtn', 50], ['momo_telecel', 18], ['momo_at', 7], ['card_visa', 18], ['card_mastercard', 7]],
          tickets: { momo: [30, 400], card: [80, 900], bank: [300, 2000] },
        },
        {
          merchant: others[1], days: 35, perDay: 25, customers: 320, hours: RETAIL_HOURS,
          mix: [['momo_mtn', 45], ['momo_telecel', 15], ['momo_at', 6], ['card_visa', 18], ['card_mastercard', 8], ['bank_transfer', 8]],
          tickets: { momo: [50, 3000], card: [200, 6000], bank: [800, 9000] },
        },
        {
          merchant: others[2], days: 35, perDay: 35, customers: 420, hours: FOOD_HOURS,
          mix: [['momo_mtn', 58], ['momo_telecel', 18], ['momo_at', 8], ['card_visa', 11], ['card_mastercard', 5]],
          tickets: { momo: [10, 150], card: [30, 300], bank: [100, 800] },
        },
      ];
      const customers = generateActivity(rnd, writer, profiles[0], at, incident);
      profiles.slice(1).forEach((p) => generateActivity(rnd, writer, p, at, incident));
      seedDesignMoments(writer, asantewaa, customers, at, incident);
      finaliseCustomers(rnd);
      seedRefundsAndDispute(at, customers);

      replaySettlements(at, historyDays + 1);
      seedSettlementDifferences(at);
      seedSupportCases(rnd, at, incident.id);
      linkCaseAuthors();
      seedDeveloperData(rnd, writer, asantewaa, at);
      writer.close();
      seedDecisions(at);
      seedNotices(at);
      seedTeamRequests(at);
      seedOnboardingHistory(ctx, at);
      setMeta('seeded_at', iso(at));
    });
  } finally {
    setClock(null);
  }
}

/** Creates the schema and seeds it. Used by the browser bootstrap and by tests. */
export async function createDemoDatabase(at: Date = new Date()): Promise<void> {
  applySchema();
  await seedDatabase(at);
}
