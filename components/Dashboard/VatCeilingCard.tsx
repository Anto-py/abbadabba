"use client";

import Link from "next/link";
import { VAT_WARNING_RATIO, type VatSummary } from "@/lib/vat";
import { formatEUR, formatEURPrecise } from "./types";

type Props = { vat: VatSummary; year: number };

export function VatCeilingCard({ vat, year }: Props) {
  const ratio = vat.ceiling > 0 ? vat.total / vat.ceiling : vat.total > 0 ? 1 : 0;
  const over = vat.remaining < 0;
  const tone =
    ratio >= 1
      ? { bar: "bg-red-600", text: "text-red-700" }
      : ratio >= VAT_WARNING_RATIO
        ? { bar: "bg-amber-500", text: "text-amber-700" }
        : { bar: "bg-emerald-600", text: "text-emerald-700" };

  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-xs uppercase tracking-wide text-zinc-500">
        Recettes soumises à TVA
      </p>
      <p className="mt-1 text-[#1a1a2e]">
        <span className={`text-2xl font-semibold ${tone.text}`}>
          {formatEURPrecise(vat.total)}
        </span>{" "}
        <span className="text-sm text-zinc-500">sur {formatEUR(vat.ceiling)} maximum</span>
      </p>
      <div
        role="progressbar"
        aria-label="Part du plafond de franchise TVA utilisée"
        aria-valuenow={Math.min(100, Math.round(ratio * 100))}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-100"
      >
        <div
          className={`h-full rounded-full ${tone.bar}`}
          style={{ width: `${Math.min(100, ratio * 100)}%` }}
        />
      </div>
      <p className={`mt-2 text-xs ${over ? "font-medium text-red-700" : "text-zinc-500"}`}>
        {over
          ? `Plafond dépassé de ${formatEURPrecise(-vat.remaining)}`
          : `Reste ${formatEURPrecise(vat.remaining)} (${Math.round(ratio * 100)} % utilisés)`}
      </p>
      <p className="mt-1 text-xs text-zinc-500">
        {vat.prorated
          ? `Plafond ${year} réduit au prorata (${formatEUR(vat.fullCeiling)} pour une année complète). `
          : `Plafond ${year} pour une année complète. `}
        <Link href="/settings" className="underline">
          Date de début
        </Link>
      </p>
    </div>
  );
}
