import { NextResponse, type NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { syncYearSheet } from "@/lib/google-sheets";
import { getActiveTripRate } from "@/lib/trip-rates";

export const runtime = "nodejs";

async function getUserId() {
  const session = await getServerSession(authOptions);
  return (session?.user as { id?: string } | undefined)?.id ?? null;
}

export async function GET() {
  const userId = await getUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { marginalTaxRate: true, homeAddress: true, vatFranchiseStart: true },
  });
  if (!user) return NextResponse.json({ error: "Introuvable" }, { status: 404 });

  const activeRate = await getActiveTripRate(userId);
  return NextResponse.json({
    marginalTaxRate: user.marginalTaxRate,
    homeAddress: user.homeAddress,
    vatFranchiseStart: user.vatFranchiseStart,
    activeTripRate: activeRate
      ? { id: activeRate.id, ratePerKm: activeRate.ratePerKm, validFrom: activeRate.validFrom }
      : null,
  });
}

export async function PATCH(request: NextRequest) {
  const userId = await getUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  }

  const data: {
    marginalTaxRate?: number;
    homeAddress?: string | null;
    vatFranchiseStart?: Date | null;
  } = {};

  if ("marginalTaxRate" in body) {
    const rate = body.marginalTaxRate;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 100) {
      return NextResponse.json(
        { error: "Taux marginal invalide (0–100)" },
        { status: 400 },
      );
    }
    data.marginalTaxRate = rate;
  }

  if ("homeAddress" in body) {
    const addr = body.homeAddress;
    if (addr === null || addr === "") {
      data.homeAddress = null;
    } else if (typeof addr === "string") {
      data.homeAddress = addr.trim() || null;
    } else {
      return NextResponse.json({ error: "Adresse invalide" }, { status: 400 });
    }
  }

  if ("vatFranchiseStart" in body) {
    const start = body.vatFranchiseStart;
    if (start === null) {
      data.vatFranchiseStart = null;
    } else {
      const d =
        typeof start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(start) ? new Date(start) : null;
      if (!d || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== start) {
        return NextResponse.json({ error: "Date de début invalide" }, { status: 400 });
      }
      data.vatFranchiseStart = d;
    }
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Aucun champ à mettre à jour" }, { status: 400 });
  }

  const previous = await prisma.user.findUnique({
    where: { id: userId },
    select: { vatFranchiseStart: true },
  });

  const updated = await prisma.user.update({
    where: { id: userId },
    data,
    select: { marginalTaxRate: true, homeAddress: true, vatFranchiseStart: true },
  });
  // Le plafond de l'onglet TVA dépend de cette date : on resynchronise les Sheets déjà créés.
  if ("vatFranchiseStart" in data) {
    const jwt = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });
    const accessToken = jwt?.accessToken as string | undefined;
    const years = [previous?.vatFranchiseStart, updated.vatFranchiseStart]
      .filter((d): d is Date => d != null)
      .map((d) => d.getUTCFullYear());
    if (accessToken && years.length > 0) {
      const yearSheets = await prisma.yearSheet.findMany({
        where: { userId, year: { in: years } },
        select: { year: true },
      });
      for (const { year } of yearSheets) {
        // Base vidée : le Sheet est alors la seule copie lisible, ne pas l'écraser par du vide.
        const count = await prisma.transaction.count({ where: { userId, fiscalYear: year } });
        if (count > 0) syncYearSheet({ userId, year, accessToken });
      }
    }
  }

  return NextResponse.json(updated);
}
