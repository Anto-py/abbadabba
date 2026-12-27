import { google } from "googleapis";
import { Readable } from "node:stream";

const ROOT_FOLDER_NAME = "Abbadaba";

export function getDriveClient(accessToken: string) {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.drive({ version: "v3", auth });
}

async function getOrCreateFolder(
  drive: ReturnType<typeof getDriveClient>,
  name: string,
  parentId: string
): Promise<string> {
  const safeName = name.replace(/'/g, "\\'");
  const res = await drive.files.list({
    q: `name='${safeName}' and '${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: "files(id)",
    spaces: "drive",
  });
  if (res.data.files && res.data.files.length > 0) {
    return res.data.files[0].id!;
  }
  const folder = await drive.files.create({
    requestBody: {
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId],
    },
    fields: "id",
  });
  return folder.data.id!;
}

// Dossier de premier niveau dans Abbadaba/.
export async function getAppFolder(
  drive: ReturnType<typeof getDriveClient>,
  name: string,
): Promise<string> {
  const rootId = await getOrCreateFolder(drive, ROOT_FOLDER_NAME, "root");
  return getOrCreateFolder(drive, name, rootId);
}

export async function uploadToDrive(
  accessToken: string,
  fileBuffer: Buffer,
  mimeType: string,
  fileName: string,
  year: number,
  type: "EXPENSE" | "INCOME",
  categoryCode?: string,
): Promise<{ driveId: string; webViewLink: string; fileName: string }> {
  const drive = getDriveClient(accessToken);

  const rootId = await getOrCreateFolder(drive, ROOT_FOLDER_NAME, "root");
  const yearFolderId = await getOrCreateFolder(drive, String(year), rootId);

  let parentId: string;
  if (type === "INCOME") {
    parentId = await getOrCreateFolder(drive, "recettes", yearFolderId);
  } else {
    if (!categoryCode) throw new Error("categoryCode requis pour une dépense");
    const expensesId = await getOrCreateFolder(drive, "depenses", yearFolderId);
    parentId = await getOrCreateFolder(drive, categoryCode, expensesId);
  }

  const file = await drive.files.create({
    requestBody: {
      name: fileName,
      parents: [parentId],
    },
    media: {
      mimeType,
      body: Readable.from(fileBuffer),
    },
    fields: "id,webViewLink",
  });

  return {
    driveId: file.data.id!,
    webViewLink: file.data.webViewLink!,
    fileName,
  };
}

// Corbeille Drive : récupérable 30 jours, contrairement à files.delete.
export async function trashInDrive(accessToken: string, fileId: string): Promise<void> {
  const drive = getDriveClient(accessToken);
  await drive.files.update({ fileId, requestBody: { trashed: true } });
}

// Ressort des fichiers de la corbeille. Renvoie le nombre de fichiers introuvables.
export async function untrashInDrive(accessToken: string, fileIds: string[]): Promise<number> {
  const drive = getDriveClient(accessToken);
  let missing = 0;
  for (let i = 0; i < fileIds.length; i += 5) {
    const results = await Promise.allSettled(
      fileIds
        .slice(i, i + 5)
        .map((fileId) => drive.files.update({ fileId, requestBody: { trashed: false } })),
    );
    missing += results.filter((r) => r.status === "rejected").length;
  }
  return missing;
}

export async function uploadToYearFolder(
  accessToken: string,
  fileBuffer: Buffer,
  mimeType: string,
  fileName: string,
  year: number,
): Promise<{ driveId: string; webViewLink: string }> {
  const drive = getDriveClient(accessToken);
  const rootId = await getOrCreateFolder(drive, ROOT_FOLDER_NAME, "root");
  const yearFolderId = await getOrCreateFolder(drive, String(year), rootId);

  const file = await drive.files.create({
    requestBody: { name: fileName, parents: [yearFolderId] },
    media: { mimeType, body: Readable.from(fileBuffer) },
    fields: "id,webViewLink",
  });

  return { driveId: file.data.id!, webViewLink: file.data.webViewLink! };
}
