"use client";

import { useState } from "react";
import { formatEURPrecise } from "@/components/Dashboard/types";

type Backup = {
  id: string;
  savedAt: string;
  count: number;
  trips: number;
  locked: boolean;
};

type Source = { title: string; body: { fileId: string } | { content: string } };

type Preview = {
  backup: { transactions: number; trips: number };
  current: { transactions: number };
  missing: {
    transactions: {
      id: string;
      date: string;
      type: "INCOME" | "EXPENSE";
      amount: number;
      description: string | null;
    }[];
    trips: number;
    categories: number;
    tripRates: number;
    settings: number;
  };
};

type Result = {
  added: { transactions: number; trips: number; categories: number; tripRates: number };
  missingProofs: number;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

const fmtSavedAt = (iso: string) =>
  new Date(iso).toLocaleString("fr-BE", { dateStyle: "long", timeStyle: "short" });

const fmtDay = (iso: string) =>
  new Date(iso).toLocaleDateString("fr-BE", { day: "2-digit", month: "2-digit", year: "numeric" });

function summary(n: { transactions: number; trips: number; categories: number; tripRates: number }) {
  return [
    n.transactions > 0 && plural(n.transactions, "transaction"),
    n.trips > 0 && plural(n.trips, "trajet"),
    n.categories > 0 && plural(n.categories, "catégorie"),
    n.tripRates > 0 && plural(n.tripRates, "taux km", "taux km"),
  ]
    .filter(Boolean)
    .join(", ");
}

const post = (body: object): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: "no-store", ...init });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ?? "Échec");
  return j as T;
}

export function BackupRestoreManager() {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [selected, setSelected] = useState<Source | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState<null | "list" | "preview" | "restore">(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: "list" | "preview" | "restore", action: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Échec");
    } finally {
      setBusy(null);
    }
  }

  const loadList = () =>
    run("list", async () => {
      setResult(null);
      setBackups((await call<{ backups: Backup[] }>("/api/admin/restore")).backups);
    });

  const choose = (source: Source) =>
    run("preview", async () => {
      setResult(null);
      setPreview(null);
      setSelected(source);
      setPreview(await call<Preview>("/api/admin/restore", post(source.body)));
    });

  async function importFile(file: File) {
    if (file.size > 10 * 1024 * 1024) return setError("Fichier trop lourd (10 Mo maximum).");
    await choose({ title: file.name, body: { content: await file.text() } });
  }

  const close = () => {
    setSelected(null);
    setPreview(null);
    setError(null);
  };

  const restore = (source: Source) =>
    run("restore", async () => {
      const r = await call<Result>("/api/admin/restore", post({ ...source.body, apply: true }));
      setSelected(null);
      setPreview(null);
      setBackups(null);
      setResult(r);
    });

  const missing = preview?.missing;
  const nothing =
    missing &&
    missing.transactions.length + missing.trips + missing.categories + missing.tripRates + missing.settings === 0;

  return (
    <div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-xs text-zinc-500">
        L&apos;app enregistre une copie complète dans ton Drive à chaque changement. Restaurer
        rajoute ce qui manque, sans rien remplacer ni supprimer.
      </p>

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {result && (
        <div role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Restauration terminée&nbsp;: {summary(result.added) || "réglages complétés"}.
          {result.missingProofs > 0 && (
            <p className="mt-1 text-xs">
              {plural(result.missingProofs, "preuve")} introuvable
              {result.missingProofs > 1 ? "s" : ""} dans Drive.
            </p>
          )}
        </div>
      )}

      {!selected && backups === null && (
        <button
          type="button"
          onClick={loadList}
          disabled={busy !== null}
          className="w-full rounded-xl bg-[#1a1a2e] py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy === "list" ? "Recherche dans Drive…" : "Voir mes copies"}
        </button>
      )}

      {!selected && backups?.length === 0 && (
        <p className="text-sm text-zinc-600">
          Aucune copie pour l&apos;instant. La première se fera à ta prochaine transaction.
        </p>
      )}

      {!selected && backups && backups.length > 0 && (
        <ul className="max-h-80 divide-y divide-zinc-100 overflow-y-auto">
          {backups.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-sm text-[#1a1a2e]">{fmtSavedAt(b.savedAt)}</p>
                <p className="text-xs text-zinc-500">
                  {plural(b.count, "transaction")}, {plural(b.trips, "trajet")}
                  {b.locked && " · avant une restauration"}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  choose({ title: `Copie du ${fmtSavedAt(b.savedAt)}`, body: { fileId: b.id } })
                }
                disabled={busy !== null}
                className="shrink-0 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-[#1a1a2e] disabled:opacity-50"
              >
                Restaurer
              </button>
            </li>
          ))}
        </ul>
      )}

      {!selected && (
        <label
          className={`block w-full cursor-pointer rounded-xl border border-zinc-300 py-2 text-center text-sm font-medium text-[#1a1a2e] focus-within:ring-2 focus-within:ring-[#1a1a2e] ${
            busy !== null ? "pointer-events-none opacity-50" : ""
          }`}
        >
          Importer un fichier JSON
          <input
            type="file"
            accept="application/json,.json"
            disabled={busy !== null}
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) importFile(file);
            }}
          />
        </label>
      )}

      {selected && (
        <div className="space-y-3">
          <p className="break-words text-sm font-medium text-[#1a1a2e]">{selected.title}</p>
          {busy === "preview" && <p className="text-sm text-zinc-500">Comparaison avec ta base…</p>}
          {preview && missing && (
            <>
              <p className="text-sm text-zinc-700">
                La copie contient {plural(preview.backup.transactions, "transaction")}, ta base en a{" "}
                {preview.current.transactions}.{" "}
                {nothing ? (
                  <strong>Ta base contient déjà tout.</strong>
                ) : (
                  <>
                    <strong>
                      À rajouter&nbsp;:{" "}
                      {summary({ ...missing, transactions: missing.transactions.length }) ||
                        "des réglages"}
                      .
                    </strong>{" "}
                    Rien ne sera supprimé.
                  </>
                )}
              </p>
              {missing.transactions.length > 0 && (
                <ul className="max-h-48 divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200 px-3 text-xs">
                  {missing.transactions.map((t) => (
                    <li key={t.id} className="flex justify-between gap-3 py-1.5">
                      <span className="min-w-0 truncate text-zinc-600">
                        {fmtDay(t.date)} · {t.description ?? "sans nom"}
                      </span>
                      <span
                        className={`shrink-0 ${t.type === "INCOME" ? "text-emerald-700" : "text-red-700"}`}
                      >
                        {t.type === "INCOME" ? "+" : "−"} {formatEURPrecise(t.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="flex gap-2">
            {preview && !nothing && (
              <button
                type="button"
                onClick={() => restore(selected)}
                disabled={busy !== null}
                className="flex-1 rounded-xl bg-[#1a1a2e] py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy === "restore" ? "Restauration…" : "Rajouter ce qui manque"}
              </button>
            )}
            <button
              type="button"
              onClick={close}
              disabled={busy !== null}
              className="rounded-xl px-4 py-2 text-sm text-zinc-600 disabled:opacity-50"
            >
              {nothing ? "Fermer" : "Annuler"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
