import { NextResponse, type NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { getAutoBackups, readAutoBackup, runAutoBackup } from "@/lib/auto-backup";
import { untrashInDrive } from "@/lib/google-drive";
import { syncYearSheet } from "@/lib/google-sheets";
import { RestoreError, applyRestore, parseBackup, previewRestore } from "@/lib/restore";

export const runtime = "nodejs";

async function authenticate(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const jwt = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });
  const accessToken = jwt?.accessToken as string | undefined;
  if (!accessToken) {
    return {
      error: NextResponse.json(
        { error: "Session Google expirée — reconnecte-toi." },
        { status: 401 },
      ),
    };
  }
  return { userId, accessToken };
}

function failure(e: unknown, message: string) {
  if (e instanceof RestoreError) {
    return NextResponse.json({ error: e.message }, { status: 422 });
  }
  console.error(message, e instanceof Error ? e.message : String(e));
  return NextResponse.json({ error: message }, { status: 500 });
}

const MAX_CONTENT = 10 * 1024 * 1024;

export async function GET(request: NextRequest) {
  const auth = await authenticate(request);
  if ("error" in auth) return auth.error;
  try {
    return NextResponse.json({ backups: await getAutoBackups(auth.accessToken) });
  } catch (e) {
    return failure(e, "Lecture des copies impossible dans Drive.");
  }
}

// Source : fileId (copie dans Drive) ou content (fichier importé). Sans apply, simple aperçu.
export async function POST(request: NextRequest) {
  const auth = await authenticate(request);
  if ("error" in auth) return auth.error;
  const { userId, accessToken } = auth;
  const body = await request.json().catch(() => null);
  const { fileId, content, apply } = body ?? {};
  if (typeof fileId !== "string" && typeof content !== "string") {
    return NextResponse.json({ error: "Copie manquante" }, { status: 400 });
  }
  if (typeof content === "string" && content.length > MAX_CONTENT) {
    return NextResponse.json({ error: "Fichier trop lourd (10 Mo maximum)." }, { status: 413 });
  }

  let backup;
  try {
    backup = parseBackup(
      typeof content === "string" ? content : await readAutoBackup(accessToken, fileId),
    );
    if (apply !== true) return NextResponse.json(await previewRestore(userId, backup));
  } catch (e) {
    return failure(e, "Lecture de la copie impossible. Rien n'a été modifié.");
  }

  // Copie de l'état actuel : si elle échoue, on ne touche à rien.
  try {
    await runAutoBackup({ userId, accessToken }, { locked: true });
  } catch (e) {
    return failure(e, "Restauration annulée : Drive n'a pas répondu. Rien n'a été modifié.");
  }

  let result;
  try {
    result = await applyRestore(userId, backup);
  } catch (e) {
    return failure(e, "Restauration annulée. Rien n'a été modifié.");
  }

  const { years, proofIds, ...added } = result;
  const missingProofs = await untrashInDrive(accessToken, proofIds);
  for (const year of years) syncYearSheet({ userId, year, accessToken });
  return NextResponse.json({ added, missingProofs });
}
