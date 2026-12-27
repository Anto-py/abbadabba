import { Readable } from "node:stream";
import { buildBackup } from "@/lib/backup-data";
import { getAppFolder, getDriveClient } from "@/lib/google-drive";

const FOLDER_NAME = "sauvegardes";
const KEEP_RECENT = 30;

type Args = { userId: string; accessToken: string };
type BackupFile = {
  id: string;
  name: string;
  day: string;
  savedAt: string;
  count: number;
  trips: number;
  locked: boolean;
};

// Garde les 30 fichiers les plus récents, puis le dernier de chaque mois. Liste triée du plus récent au plus ancien.
export function selectExpired<T extends { day: string }>(files: T[]): T[] {
  const months = new Set<string>();
  return files.slice(KEEP_RECENT).filter((f) => {
    const month = f.day.slice(0, 7);
    if (months.has(month)) return true;
    months.add(month);
    return false;
  });
}

async function listBackups(
  drive: ReturnType<typeof getDriveClient>,
  folderId: string,
): Promise<BackupFile[]> {
  const files: BackupFile[] = [];
  let pageToken: string | undefined;
  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed=false and appProperties has { key='kind' and value='auto_backup' }`,
      fields: "nextPageToken,files(id,name,modifiedTime,appProperties)",
      pageSize: 1000,
      pageToken,
      spaces: "drive",
    });
    for (const f of res.data.files ?? []) {
      files.push({
        id: f.id!,
        name: f.name!,
        day: f.appProperties?.day ?? "",
        savedAt: f.modifiedTime ?? "",
        count: Number(f.appProperties?.count ?? 0),
        trips: Number(f.appProperties?.trips ?? 0),
        locked: f.appProperties?.locked === "1",
      });
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
  return files.sort((a, b) => b.name.localeCompare(a.name));
}

export async function getAutoBackups(accessToken: string): Promise<BackupFile[]> {
  const drive = getDriveClient(accessToken);
  return listBackups(drive, await getAppFolder(drive, FOLDER_NAME));
}

export async function readAutoBackup(accessToken: string, fileId: string): Promise<string> {
  const drive = getDriveClient(accessToken);
  const meta = await drive.files.get({ fileId, fields: "appProperties" });
  if (meta.data.appProperties?.kind !== "auto_backup") throw new Error("Pas une copie de l'app");
  const res = await drive.files.get({ fileId, alt: "media" }, { responseType: "text" });
  return res.data as unknown as string;
}

// locked : copie à part, que les sauvegardes suivantes du jour ne remplacent pas.
export async function runAutoBackup(
  { userId, accessToken }: Args,
  { locked = false }: { locked?: boolean } = {},
): Promise<void> {
  const backup = await buildBackup(userId);
  const count = backup.transactions.length;
  // Une base vide n'a rien à sauver et ne doit remplacer aucune copie.
  if (count === 0) return;

  const drive = getDriveClient(accessToken);
  const folderId = await getAppFolder(drive, FOLDER_NAME);
  const files = await listBackups(drive, folderId);

  const now = new Date();
  const [day, time] = now
    .toLocaleString("sv-SE", { timeZone: "Europe/Brussels" })
    .split(" ");
  const media = () => ({
    mimeType: "application/json",
    body: Readable.from(Buffer.from(JSON.stringify(backup, null, 2), "utf8")),
  });
  const appProperties = {
    kind: "auto_backup",
    day,
    count: String(count),
    trips: String(backup.trips.length),
    ...(locked ? { locked: "1" } : {}),
  };

  const today = locked ? undefined : files.find((f) => f.day === day && !f.locked);
  // Plus d'une transaction disparue d'un coup : effacement en masse, on garde le fichier d'avant.
  if (today && count >= today.count - 1) {
    await drive.files.update({
      fileId: today.id,
      media: media(),
      requestBody: { appProperties },
    });
    return;
  }

  await drive.files.create({
    requestBody: {
      name: `Abbadaba_auto_${day}_${time.replace(/:/g, "")}.json`,
      parents: [folderId],
      appProperties,
    },
    media: media(),
    fields: "id",
  });

  for (const f of selectExpired([{ id: "", day }, ...files])) {
    await drive.files.update({ fileId: f.id, requestBody: { trashed: true } });
  }
}

// Une seule sauvegarde à la fois par utilisateur ; les demandes reçues entre-temps sont regroupées en une.
const running = new Set<string>();
const pending = new Map<string, Args>();

export async function scheduleAutoBackup(args: Args): Promise<void> {
  pending.set(args.userId, args);
  if (running.has(args.userId)) return;
  running.add(args.userId);
  try {
    let next: Args | undefined;
    while ((next = pending.get(args.userId))) {
      pending.delete(args.userId);
      try {
        await runAutoBackup(next);
      } catch (e) {
        console.error("Auto backup failed", {
          userId: args.userId,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  } finally {
    running.delete(args.userId);
  }
}
