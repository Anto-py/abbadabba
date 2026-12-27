"use client";

import { useEffect, useState } from "react";

export function VatFranchiseManager() {
  const [start, setStart] = useState("");
  const [initial, setInitial] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then((j) => {
        const v = ((j?.vatFranchiseStart as string | null) ?? "").slice(0, 10);
        setStart(v);
        setInitial(v);
      })
      .catch(() => setError("Chargement échoué"))
      .finally(() => setLoading(false));
  }, []);

  const dirty = start !== initial;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const r = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vatFranchiseStart: start || null }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error ?? "Échec");
      const v = ((j?.vatFranchiseStart as string | null) ?? "").slice(0, 10);
      setStart(v);
      setInitial(v);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Échec");
    } finally {
      setSaving(false);
    }
  }

  if (loading)
    return (
      <div className="h-28 animate-pulse rounded-2xl bg-white shadow-sm" aria-busy="true" />
    );

  return (
    <div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
      <label className="block">
        <span className="text-xs text-zinc-500">
          Date de début de la franchise (le plafond est réduit au prorata cette année-là)
        </span>
        <input
          type="date"
          value={start}
          onChange={(e) => setStart(e.target.value)}
          className="mt-1 w-full rounded-xl border border-zinc-300 px-3 py-2 text-base"
        />
      </label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {saved && !dirty && !error && <p className="text-xs text-emerald-700">Enregistré.</p>}
      <button
        type="button"
        onClick={save}
        disabled={!dirty || saving}
        className="w-full rounded-xl bg-[#1a1a2e] py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {saving ? "Enregistrement…" : "Enregistrer la date"}
      </button>
    </div>
  );
}
