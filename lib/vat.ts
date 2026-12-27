// Franchise de taxe belge (art. 56bis Code TVA) : plafond annuel de chiffre d'affaires, hors TVA.
// Loi du 23 septembre 2026 : +1 000 € par an de 2027 à 2031.
const BASE_CEILING = 25000;
const MAX_CEILING = 30000;
const DAY_MS = 86_400_000;

export const VAT_WARNING_RATIO = 0.8;

const round = (n: number) => Math.round(n * 100) / 100;

export type VatSummary = {
  total: number;
  ceiling: number;
  fullCeiling: number;
  prorated: boolean;
  remaining: number;
};

export function fullVatCeiling(year: number): number {
  return Math.min(MAX_CEILING, BASE_CEILING + Math.max(0, year - 2026) * 1000);
}

// L'année où la franchise débute, le plafond est réduit des jours déjà écoulés depuis le 1er janvier.
export function vatCeiling(year: number, franchiseStart: Date | null): number {
  const full = fullVatCeiling(year);
  if (!franchiseStart || franchiseStart.getUTCFullYear() !== year) return full;
  const yearStart = Date.UTC(year, 0, 1);
  const daysInYear = (Date.UTC(year + 1, 0, 1) - yearStart) / DAY_MS;
  const daysElapsed = Math.floor((franchiseStart.getTime() - yearStart) / DAY_MS);
  return round(full - (full * daysElapsed) / daysInYear);
}

export function summarizeVat(
  txs: { type: string; amount: number; subjectToVat: boolean }[],
  year: number,
  franchiseStart: Date | null,
): VatSummary {
  const total = round(
    txs.reduce((sum, t) => (t.type === "INCOME" && t.subjectToVat ? sum + t.amount : sum), 0),
  );
  const ceiling = vatCeiling(year, franchiseStart);
  const fullCeiling = fullVatCeiling(year);
  return {
    total,
    ceiling,
    fullCeiling,
    prorated: ceiling < fullCeiling,
    remaining: round(ceiling - total),
  };
}
