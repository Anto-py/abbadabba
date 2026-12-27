import { prisma } from "@/lib/prisma";

// Contenu d'une sauvegarde JSON. Sans année : toutes les années.
export async function buildBackup(userId: string, year?: number) {
  const where = { userId, ...(year === undefined ? {} : { fiscalYear: year }) };
  const [transactions, trips, categories, tripRates, user] = await Promise.all([
    prisma.transaction.findMany({
      where,
      include: { category: { select: { code: true, name: true, deductionRate: true } } },
      orderBy: { date: "asc" },
    }),
    prisma.trip.findMany({ where, orderBy: { date: "asc" } }),
    prisma.category.findMany({ where: { userId }, orderBy: { code: "asc" } }),
    prisma.tripRate.findMany({ where: { userId }, orderBy: { validFrom: "asc" } }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, marginalTaxRate: true, homeAddress: true, vatFranchiseStart: true },
    }),
  ]);
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    year: year ?? null,
    user,
    categories,
    tripRates,
    transactions,
    trips,
  };
}
