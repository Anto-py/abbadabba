import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { buildBackup } from "@/lib/backup-data";
import { prisma } from "@/lib/prisma";

type Json<T> = T extends Date ? string : T extends object ? { [K in keyof T]: Json<T[K]> } : T;
type FullBackup = Json<Awaited<ReturnType<typeof buildBackup>>>;
// reconstructed : taux déduit des trajets d'une ancienne copie, sa date de début est approximative.
type BackupRate = FullBackup["tripRates"][number] & { reconstructed?: boolean };
export type BackupContent = Omit<FullBackup, "tripRates"> & { tripRates: BackupRate[] };

export class RestoreError extends Error {}

const isDate = (v: unknown) => typeof v === "string" && !isNaN(new Date(v).getTime());

// Format 1 (avant le 27/12/2026) : catégories sans identifiant, pas de taux km, parfois pas de statut TVA.
function upgradeV1(b: BackupContent): BackupContent {
  if (![b.transactions, b.trips, b.categories].every(Array.isArray)) return b;
  const idByCode = new Map(b.transactions.map((t) => [t.category?.code, t.categoryId]));
  const rates = new Map<string, BackupRate>();
  for (const t of b.trips) {
    const known = rates.get(t.tripRateId);
    if (known && known.validFrom <= t.date) continue;
    rates.set(t.tripRateId, {
      id: t.tripRateId,
      ratePerKm: t.ratePerKm,
      validFrom: t.date,
      userId: t.userId,
      createdAt: b.generatedAt,
      reconstructed: true,
    });
  }
  return {
    ...b,
    schemaVersion: 2,
    categories: b.categories.map((c) => ({
      ...c,
      id: idByCode.get(c.code) ?? randomUUID(),
      proofRequired: c.proofRequired ?? true,
      createdAt: b.generatedAt,
    })),
    tripRates: [...rates.values()],
    transactions: b.transactions.map((t) => ({ ...t, subjectToVat: t.subjectToVat ?? false })),
  };
}

export function parseBackup(raw: string): BackupContent {
  let b: BackupContent;
  try {
    b = JSON.parse(raw);
  } catch {
    throw new RestoreError("Cette copie est illisible.");
  }
  const version: unknown = b?.schemaVersion;
  if (version === 1) b = upgradeV1(b);
  else if (version !== 2) throw new RestoreError("Ce fichier n'est pas une copie d'Abbadaba.");
  const valid =
    [b.transactions, b.trips, b.categories, b.tripRates].every(Array.isArray) &&
    b.transactions.every(
      (t) =>
        typeof t.id === "string" &&
        (t.type === "INCOME" || t.type === "EXPENSE") &&
        Number.isFinite(t.amount) &&
        Number.isInteger(t.fiscalYear) &&
        isDate(t.date),
    ) &&
    b.trips.every((t) => typeof t.id === "string" && Number.isFinite(t.km) && isDate(t.date)) &&
    b.categories.every((c) => typeof c.id === "string" && typeof c.code === "string") &&
    b.tripRates.every((r) => typeof r.id === "string" && isDate(r.validFrom));
  if (!valid) throw new RestoreError("Cette copie est incomplète ou abîmée.");
  return b;
}

const rateKey = (r: { ratePerKm: number; validFrom: Date | string }) =>
  `${r.ratePerKm}|${new Date(r.validFrom).toISOString()}`;

// Ce qui est dans la copie et absent de la base. Rien n'est jamais remplacé ni supprimé.
async function computeMissing(db: Prisma.TransactionClient, userId: string, b: BackupContent) {
  const [transactions, trips, categories, rates, user] = await Promise.all([
    db.transaction.findMany({ where: { userId }, select: { id: true } }),
    db.trip.findMany({ where: { userId }, select: { id: true, transactionId: true } }),
    db.category.findMany({ where: { userId }, select: { id: true, code: true } }),
    db.tripRate.findMany({
      where: { userId },
      select: { id: true, ratePerKm: true, validFrom: true },
    }),
    db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { marginalTaxRate: true, homeAddress: true, vatFranchiseStart: true },
    }),
  ]);

  // Sur une base neuve, catégories et taux préremplis ont d'autres identifiants : on les rapproche par contenu.
  const catIds = new Set(categories.map((c) => c.id));
  const catByCode = new Map(categories.map((c) => [c.code, c.id]));
  const categoryMap = new Map<string, string>();
  const newCategories = b.categories.filter((c) => {
    const found = catIds.has(c.id) ? c.id : catByCode.get(c.code);
    categoryMap.set(c.id, found ?? c.id);
    return !found;
  });

  const rateIds = new Set(rates.map((r) => r.id));
  const rateByKey = new Map(rates.map((r) => [rateKey(r), r.id]));
  const rateMap = new Map<string, string>();
  const newRates = b.tripRates.filter((r) => {
    const found = rateIds.has(r.id)
      ? r.id
      : r.reconstructed
        ? rates.find((x) => x.ratePerKm === r.ratePerKm)?.id
        : rateByKey.get(rateKey(r));
    rateMap.set(r.id, found ?? r.id);
    return !found;
  });

  const txIds = new Set(transactions.map((t) => t.id));
  const newTransactions = b.transactions.filter((t) => !txIds.has(t.id));
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const newTrips = b.trips.filter((t) => !tripById.has(t.id));

  // Trajet resté en base alors que sa transaction avait été supprimée : on refait le lien.
  const restoredTx = new Set(newTransactions.map((t) => t.id));
  const relinks = b.trips.filter(
    (t) =>
      t.transactionId &&
      restoredTx.has(t.transactionId) &&
      tripById.has(t.id) &&
      tripById.get(t.id)!.transactionId === null,
  );

  const settings: Prisma.UserUpdateInput = {};
  if (!user.homeAddress && b.user?.homeAddress) settings.homeAddress = b.user.homeAddress;
  if (!user.vatFranchiseStart && b.user?.vatFranchiseStart) {
    settings.vatFranchiseStart = new Date(b.user.vatFranchiseStart);
  }
  // 45 est la valeur d'une base neuve : on ne la remplace que là, jamais sur une base utilisée.
  if (
    transactions.length === 0 &&
    user.marginalTaxRate === 45 &&
    b.user &&
    b.user.marginalTaxRate !== 45
  ) {
    settings.marginalTaxRate = b.user.marginalTaxRate;
  }

  return {
    currentCount: transactions.length,
    txIds,
    categoryMap,
    rateMap,
    newCategories,
    newRates,
    newTransactions,
    newTrips,
    relinks,
    settings,
  };
}

export async function previewRestore(userId: string, b: BackupContent) {
  const m = await computeMissing(prisma, userId, b);
  return {
    backup: { transactions: b.transactions.length, trips: b.trips.length },
    current: { transactions: m.currentCount },
    missing: {
      transactions: m.newTransactions
        .map((t) => ({
          id: t.id,
          date: t.date,
          type: t.type,
          amount: t.amount,
          description: t.description,
        }))
        .sort((x, y) => y.date.localeCompare(x.date)),
      trips: m.newTrips.length,
      categories: m.newCategories.length,
      tripRates: m.newRates.length,
      settings: Object.keys(m.settings).length,
    },
  };
}

// Tout ou rien : la moindre erreur annule l'ensemble.
export async function applyRestore(userId: string, b: BackupContent) {
  return prisma.$transaction(
    async (db) => {
      const m = await computeMissing(db, userId, b);

      await db.category.createMany({
        data: m.newCategories.map((c) => ({
          id: c.id,
          name: c.name,
          code: c.code,
          deductionRate: c.deductionRate,
          proofRequired: c.proofRequired,
          isDefault: c.isDefault,
          userId,
          createdAt: new Date(c.createdAt),
        })),
      });
      await db.tripRate.createMany({
        data: m.newRates.map((r) => ({
          id: r.id,
          ratePerKm: r.ratePerKm,
          validFrom: new Date(r.validFrom),
          userId,
          createdAt: new Date(r.createdAt),
        })),
      });
      await db.transaction.createMany({
        data: m.newTransactions.map((t) => ({
          id: t.id,
          type: t.type,
          date: new Date(t.date),
          amount: t.amount,
          description: t.description,
          categoryId: t.categoryId ? (m.categoryMap.get(t.categoryId) ?? null) : null,
          deductionRate: t.deductionRate,
          deductibleAmount: t.deductibleAmount,
          subjectToVat: t.subjectToVat,
          proofUrl: t.proofUrl?.startsWith("https://") ? t.proofUrl : null,
          proofFileName: t.proofFileName,
          proofDriveId: t.proofDriveId,
          fiscalYear: t.fiscalYear,
          userId,
          createdAt: new Date(t.createdAt),
        })),
      });

      const knownTx = new Set([...m.txIds, ...m.newTransactions.map((t) => t.id)]);
      await db.trip.createMany({
        data: m.newTrips.map((t) => {
          const tripRateId = m.rateMap.get(t.tripRateId);
          if (!tripRateId) throw new RestoreError("Un trajet de la copie n'a pas de taux km.");
          return {
            id: t.id,
            date: new Date(t.date),
            departure: t.departure,
            destination: t.destination,
            km: t.km,
            roundTrip: t.roundTrip,
            purpose: t.purpose,
            ratePerKm: t.ratePerKm,
            indemnity: t.indemnity,
            transactionId: t.transactionId && knownTx.has(t.transactionId) ? t.transactionId : null,
            tripRateId,
            fiscalYear: t.fiscalYear,
            userId,
            createdAt: new Date(t.createdAt),
          };
        }),
      });
      for (const t of m.relinks) {
        await db.trip.update({ where: { id: t.id }, data: { transactionId: t.transactionId } });
      }
      if (Object.keys(m.settings).length > 0) {
        await db.user.update({ where: { id: userId }, data: m.settings });
      }

      return {
        transactions: m.newTransactions.length,
        trips: m.newTrips.length,
        categories: m.newCategories.length,
        tripRates: m.newRates.length,
        years: [...new Set([...m.newTransactions, ...m.newTrips].map((t) => t.fiscalYear))],
        proofIds: m.newTransactions.map((t) => t.proofDriveId).filter((id) => id != null),
      };
    },
    { timeout: 30_000 },
  );
}
