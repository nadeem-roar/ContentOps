import { google, type drive_v3 } from 'googleapis';
import { Readable } from 'node:stream';

const SCOPES = ['https://www.googleapis.com/auth/drive'];

let cached: drive_v3.Drive | null = null;

/**
 * Drive client, authenticated one of two ways.
 *
 * 1. OAuth refresh token (preferred). Works under the common org policy
 *    `iam.disableServiceAccountKeyCreation`, which forbids downloadable service account
 *    keys. A one-time consent by an ops user yields a refresh token; the library trades
 *    it for access tokens from then on. Get one with `npm run drive:token`.
 *
 * 2. Service account key. Simpler where the org allows key creation.
 *
 * OAuth wins when both are configured, because an org that set the policy meant it.
 */
export function getDrive(): drive_v3.Drive {
  if (cached) return cached;

  const refreshToken = process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;

  if (refreshToken && clientId && clientSecret) {
    const auth = new google.auth.OAuth2({ clientId, clientSecret });
    auth.setCredentials({ refresh_token: refreshToken });
    cached = google.drive({ version: 'v3', auth });
    return cached;
  }

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

  if (email && rawKey) {
    const auth = new google.auth.JWT({
      email,
      // Hosts store the key with literal \n sequences.
      key: rawKey.replace(/\\n/g, '\n'),
      scopes: SCOPES,
      subject: process.env.GOOGLE_DRIVE_IMPERSONATE_USER || undefined,
    });

    cached = google.drive({ version: 'v3', auth });
    return cached;
  }

  throw new Error(
    'Google Drive is not configured. Set either GOOGLE_OAUTH_CLIENT_ID + ' +
      'GOOGLE_OAUTH_CLIENT_SECRET + GOOGLE_OAUTH_REFRESH_TOKEN, or ' +
      'GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.',
  );
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** Drive query strings take single quotes; escape any in a folder name. */
function escapeForQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Finds a child folder by name, creating it if absent. Idempotent, so replaying a sync
 * never produces a second "Q4 Launch" folder next to the first.
 */
export async function ensureFolder(name: string, parentId: string): Promise<string> {
  const drive = getDrive();
  const safeName = escapeForQuery(name);

  const existing = await drive.files.list({
    q: `name = '${safeName}' and '${parentId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`,
    fields: 'files(id, name)',
    pageSize: 1,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });

  const found = existing.data.files?.[0]?.id;
  if (found) return found;

  const created = await drive.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    fields: 'id',
    supportsAllDrives: true,
  });

  if (!created.data.id) {
    throw new Error(`Drive did not return an id for folder "${name}"`);
  }

  return created.data.id;
}

/**
 * Builds (or reuses) a folder path under `parentId`, one segment at a time, and returns
 * the id of the last one. Sequential on purpose: parallel calls would race to create the
 * same parent twice.
 */
export async function ensureFolderPath(parentId: string, segments: string[]): Promise<string> {
  let current = parentId;
  for (const segment of segments) {
    current = await ensureFolder(segment, current);
  }
  return current;
}

/**
 * An item's folders: <itemFolderId>/{Drafts,Final}. Uploads land in Drafts/ and the
 * approved creative is moved to Final/, so Drive mirrors the pipeline rather than only
 * receiving the end result.
 */
export async function ensureItemSubfolders(itemFolderId: string): Promise<{
  draftsFolderId: string;
  finalFolderId: string;
}> {
  const draftsFolderId = await ensureFolder('Drafts', itemFolderId);
  const finalFolderId = await ensureFolder('Final', itemFolderId);
  return { draftsFolderId, finalFolderId };
}

/**
 * Moves a file between folders and renames it in one call. Used to promote an approved
 * creative from Drafts/ to Final/ under the naming convention.
 */
export async function moveAndRename(params: {
  fileId: string;
  fromParentId: string | null;
  toParentId: string;
  name: string;
}): Promise<string> {
  const drive = getDrive();

  const updated = await drive.files.update({
    fileId: params.fileId,
    addParents: params.toParentId,
    removeParents: params.fromParentId ?? undefined,
    requestBody: { name: params.name },
    fields: 'id, webViewLink',
    supportsAllDrives: true,
  });

  return (
    updated.data.webViewLink ?? `https://drive.google.com/file/d/${params.fileId}/view`
  );
}

/** Streams a file's bytes back out of Drive, for serving previews through the app. */
export async function downloadFile(fileId: string): Promise<{
  stream: NodeJS.ReadableStream;
  mimeType: string;
}> {
  const drive = getDrive();

  const meta = await drive.files.get({
    fileId,
    fields: 'mimeType',
    supportsAllDrives: true,
  });

  const res = await drive.files.get(
    { fileId, alt: 'media', supportsAllDrives: true },
    { responseType: 'stream' },
  );

  return {
    stream: res.data as unknown as NodeJS.ReadableStream,
    mimeType: meta.data.mimeType ?? 'application/octet-stream',
  };
}

export interface UploadResult {
  fileId: string;
  webViewLink: string;
}

/**
 * Accepts a stream so a 500 MB video is never held in memory on its way to Drive.
 * A Buffer is still accepted for small, already-materialised payloads.
 */
export async function uploadFile(params: {
  name: string;
  mimeType: string;
  parentId: string;
  body: Buffer | NodeJS.ReadableStream;
}): Promise<UploadResult> {
  const drive = getDrive();

  const created = await drive.files.create({
    requestBody: { name: params.name, parents: [params.parentId] },
    media: {
      mimeType: params.mimeType,
      body: Buffer.isBuffer(params.body) ? Readable.from(params.body) : params.body,
    },
    fields: 'id, webViewLink',
    supportsAllDrives: true,
  });

  if (!created.data.id) {
    throw new Error(`Drive upload of "${params.name}" returned no file id`);
  }

  return {
    fileId: created.data.id,
    webViewLink:
      created.data.webViewLink ?? `https://drive.google.com/file/d/${created.data.id}/view`,
  };
}

/** Where a file or folder sits now: its first parent and its name. */
export async function getParentAndName(fileId: string): Promise<{ parentId: string | null; name: string }> {
  const drive = getDrive();
  const res = await drive.files.get({ fileId, fields: 'parents, name', supportsAllDrives: true });
  return { parentId: res.data.parents?.[0] ?? null, name: res.data.name ?? '' };
}

/**
 * Moves a folder under a new parent and renames it, keeping everything inside. Used when
 * an item is reassigned or rescheduled, so its Drafts/ and Final/ go with it rather than
 * a second folder being started.
 */
export async function moveFolder(params: {
  folderId: string;
  fromParentId: string | null;
  toParentId: string;
  name: string;
}): Promise<void> {
  const drive = getDrive();
  await drive.files.update({
    fileId: params.folderId,
    addParents: params.fromParentId === params.toParentId ? undefined : params.toParentId,
    removeParents:
      params.fromParentId && params.fromParentId !== params.toParentId ? params.fromParentId : undefined,
    requestBody: { name: params.name },
    fields: 'id',
    supportsAllDrives: true,
  });
}

export interface DriveFileInfo {
  id: string;
  name: string;
  mimeType: string | null;
  size: number | null;
  webViewLink: string | null;
  thumbnailLink: string | null;
  parentId: string | null;
  modifiedByEmail: string | null;
}

/**
 * Every file (not folder) directly inside any of `parentIds`. Batched so the Drafts
 * watcher checks dozens of items in a few calls and stays inside the cron's time limit.
 */
export async function listFilesIn(parentIds: string[]): Promise<DriveFileInfo[]> {
  const drive = getDrive();
  const out: DriveFileInfo[] = [];

  for (let i = 0; i < parentIds.length; i += 40) {
    const chunk = parentIds.slice(i, i + 40);
    const parents = chunk.map((id) => `'${escapeForQuery(id)}' in parents`).join(' or ');
    let pageToken: string | undefined;

    do {
      const res = await drive.files.list({
        q: `(${parents}) and mimeType != '${FOLDER_MIME}' and trashed = false`,
        fields:
          'nextPageToken, files(id, name, mimeType, size, webViewLink, thumbnailLink, parents, lastModifyingUser(emailAddress))',
        pageSize: 1000,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      for (const f of res.data.files ?? []) {
        if (!f.id) continue;
        out.push({
          id: f.id,
          name: f.name ?? 'Untitled',
          mimeType: f.mimeType ?? null,
          size: f.size ? Number(f.size) : null,
          webViewLink: f.webViewLink ?? null,
          thumbnailLink: f.thumbnailLink ?? null,
          parentId: f.parents?.find((p) => chunk.includes(p)) ?? f.parents?.[0] ?? null,
          modifiedByEmail: f.lastModifyingUser?.emailAddress?.toLowerCase() ?? null,
        });
      }
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
  }

  return out;
}
