import { eventFromPath } from '../../shared/domain.ts';
import type { Api, UploadMeta } from '../../shared/api.ts';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { newId } from './id.ts';

export type Input = {
  filename: string;
  path: string;
  source: string;
  sourceRef?: string;
  blob: () => Promise<Blob>;
};
type QueueItem = { key: string; album: string; meta: UploadMeta; preview: Blob };
export type ImportProgress = { done: number; total: number; duplicates: number; errors: string[] };

let db: Promise<IDBDatabase> | undefined;
function queueDB() {
  db ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('wedding-upload-queue', 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore('previews', { keyPath: 'key' }).createIndex('album', 'album');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return db;
}

async function updateQueue(task: (store: IDBObjectStore) => void) {
  const handle = await queueDB();
  await new Promise<void>((resolve, reject) => {
    const tx = handle.transaction('previews', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
    task(tx.objectStore('previews'));
  });
}

export async function pendingUploads(album: string) {
  const handle = await queueDB();
  return new Promise<QueueItem[]>((resolve, reject) => {
    const request = handle.transaction('previews').objectStore('previews').index('album').getAll(album);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function folderFiles(files: File[]) {
  return files
    .filter(
      (file) =>
        file.type.startsWith('image/') ||
        /\.(jpe?g|png|heic|heif|webp|avif|tiff?|bmp)$/i.test(file.name),
    )
    .map((file) => {
      const path = file.webkitRelativePath || file.name;
      return {
        filename: file.name,
        source: path.includes('/') ? path.split('/')[0] : 'Laptop files',
        path,
        blob: async () => file,
      };
    });
}

export async function dropFiles(transfer: DataTransfer): Promise<Input[]> {
  const plain = Array.from(transfer.files);
  const roots = Array.from(transfer.items)
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => !!entry);
  if (!roots.length) return folderFiles(plain);
  const result: Input[] = [];
  async function walk(entry: FileSystemEntry) {
    if (entry.isDirectory) {
      const read = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const entries = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          read.readEntries(resolve, reject),
        );
        if (!entries.length) break;
        for (const child of entries) await walk(child);
      }
    } else {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      if (!folderFiles([file]).length) return;
      const path = entry.fullPath.replace(/^\/+/, '');
      result.push({
        filename: file.name,
        path,
        source: path.split('/')[0] || 'Laptop files',
        blob: async () => file,
      });
    }
  }
  for (const root of roots) await walk(root);
  return result;
}

async function smallPreview(blob: Blob) {
  let bitmap: ImageBitmap | HTMLImageElement;
  let objectUrl: string | undefined;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    objectUrl = URL.createObjectURL(blob);
    bitmap = new Image();
    bitmap.src = objectUrl;
    try {
      await bitmap.decode();
    } catch {
      URL.revokeObjectURL(objectUrl);
      throw new Error('This browser could not read the image format.');
    }
  }
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image compression is unavailable.');
    for (const size of [1440, 1152, 960, 720, 540]) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.83, 0.7, 0.58]) {
        const encoded = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
        if (encoded && encoded.size <= 300_000) return encoded;
      }
    }
    throw new Error('This photo could not be made into a 300 KB preview.');
  } finally {
    if ('close' in bitmap) bitmap.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

export async function importPreviews(
  api: Api,
  album: string,
  inputs: Input[],
  known: Map<string, string>,
  progress: (s: ImportProgress) => void,
) {
  const pending = await pendingUploads(album);
  const work = [...pending.map((item) => ({ item })), ...inputs.map((input) => ({ input }))] as (
    { item: QueueItem } | { input: Input }
  )[];
  const status: ImportProgress = { total: work.length, done: 0, duplicates: 0, errors: [] };
  progress({ ...status });
  let index = 0;
  const active = new Set<string>();
  const next = async () => {
    for (;;) {
      const entry = work[index++];
      if (!entry) return;
      const filename = 'item' in entry ? entry.item.meta.filename : entry.input.filename;
      let claimed: string | undefined;
      try {
        if (!navigator.onLine) throw new Error('Offline. Resume when you reconnect.');
        let item: QueueItem;
        if ('item' in entry) item = entry.item;
        else {
          const { input } = entry;
          const blob = await input.blob();
          const hash = sha256.create();
          const reader = blob.stream().getReader();
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            hash.update(value);
          }
          const digest = bytesToHex(hash.digest());
          if (known.has(digest) || active.has(digest)) {
            status.duplicates++;
            continue;
          }
          active.add(digest);
          claimed = digest;
          const meta = {
            id: newId(),
            digest,
            filename,
            source: input.source,
            relativePath: input.path,
            sourceRef: input.sourceRef,
            event: eventFromPath(input.path),
          };
          item = { key: album + ':' + digest, album, meta, preview: await smallPreview(blob) };
          await updateQueue((store) => store.put(item));
        }
        const saved = await api.upload(album, item.meta, item.preview);
        if (saved.duplicate) status.duplicates++;
        known.set(item.meta.digest, saved.id);
        await updateQueue((store) => store.delete(item.key));
      } catch (error) {
        status.errors.push(
          filename + ' — ' + (error instanceof Error ? error.message : 'Try this file again.'),
        );
      } finally {
        if (claimed) active.delete(claimed);
        status.done++;
        progress({ ...status, errors: [...status.errors] });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, work.length) }, next));
}

export async function loadScript(src: string) {
  const found = document.querySelector<HTMLScriptElement>('script[src="' + src + '"]');
  if (found?.dataset.ready === 'true') return;
  await new Promise<void>((resolve, reject) => {
    const script = found ?? document.createElement('script');
    script.addEventListener(
      'load',
      () => {
        script.dataset.ready = 'true';
        resolve();
      },
      { once: true },
    );
    script.addEventListener(
      'error',
      () => {
        script.remove();
        reject(new Error('This provider could not load. Try again.'));
      },
      { once: true },
    );
    if (!found) {
      script.src = src;
      script.async = true;
      document.head.append(script);
    }
  });
}

type DriveResponse = { access_token?: string; error?: string };
type DriveIdentity = {
  accounts: {
    oauth2: {
      initTokenClient: (settings: {
        client_id: string;
        scope: string;
        callback: (token: DriveResponse) => void;
        error_callback: () => void;
      }) => { requestAccessToken: (settings: { prompt: string }) => void };
    };
  };
};
type DriveFile = { id: string; name: string; mimeType: string; resourceKey?: string };

let driveIdentity: DriveIdentity | undefined;
export async function prepareDrive() {
  await loadScript('https://accounts.google.com/gsi/client');
  driveIdentity = (window as unknown as { google: DriveIdentity }).google;
}

export async function driveFiles(
  link: string,
  clientId: string | null,
  apiKey: string | null,
): Promise<Input[]> {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error('Paste a Google Drive folder link.');
  }
  const folderId =
    /^\/(?:drive\/(?:u\/\d+\/)?)?folders\/([\w-]+)/.exec(url.pathname)?.[1] ??
    url.searchParams.get('id');
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'drive.google.com' ||
    !folderId ||
    !/^[\w-]+$/.test(folderId)
  ) {
    throw new Error('Paste a Google Drive folder link.');
  }
  let token: string | undefined;
  if (clientId && driveIdentity) {
    token = await new Promise<string>((resolve, reject) => {
      const client = driveIdentity!.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/drive.readonly',
        callback: (value) =>
          value.access_token
            ? resolve(value.access_token)
            : reject(new Error('Google Drive access was declined.')),
        error_callback: () => reject(new Error('Google sign-in closed. Try again.')),
      });
      client.requestAccessToken({ prompt: 'select_account' });
    });
  } else if (!apiKey)
    throw new Error(
      'Google Drive access needs to be configured. You can add a downloaded folder in the meantime.',
    );

  async function drive(path: string, params: Record<string, string>, fileKey?: string) {
    const query = new URLSearchParams(params);
    if (apiKey && !token) query.set('key', apiKey);
    const keys = [
      url.searchParams.get('resourcekey') ? folderId + '/' + url.searchParams.get('resourcekey') : '',
      fileKey,
    ]
      .filter(Boolean)
      .join(',');
    const response = await fetch('https://www.googleapis.com/drive/v3/files' + path + '?' + query, {
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(keys ? { 'X-Goog-Drive-Resource-Keys': keys } : {}),
      },
    });
    if (!response.ok)
      throw new Error(
        'Google Drive could not open this folder. Check sharing permission and try again.',
      );
    return response;
  }

  const root = (await (
    await drive('/' + folderId, { fields: 'id,name,mimeType', supportsAllDrives: 'true' })
  ).json()) as DriveFile;
  if (root.mimeType !== 'application/vnd.google-apps.folder')
    throw new Error('Choose a Google Drive folder.');
  const inputs: Input[] = [];
  const todo = [{ dir: root, path: root.name }];
  const visited = new Set<string>();
  while (todo.length) {
    const { dir, path } = todo.shift()!;
    if (visited.has(dir.id)) continue;
    visited.add(dir.id);
    let cursor = '';
    do {
      const key = dir.resourceKey ? dir.id + '/' + dir.resourceKey : undefined;
      const data = (await (
        await drive(
          '',
          {
            q: "'" + dir.id + "' in parents and trashed=false",
            fields: 'nextPageToken,files(id,name,mimeType,resourceKey)',
            pageSize: '1000',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
            ...(cursor ? { pageToken: cursor } : {}),
          },
          key,
        )
      ).json()) as { nextPageToken?: string; files: DriveFile[] };
      for (const file of data.files ?? []) {
        if (file.mimeType === 'application/vnd.google-apps.folder')
          todo.push({ dir: file, path: path + '/' + file.name });
        if (!file.mimeType.startsWith('image/')) continue;
        inputs.push({
          filename: file.name,
          source: 'Google Drive · ' + root.name,
          path: path + '/' + file.name,
          sourceRef: file.id,
          blob: async () =>
            (
              await drive(
                '/' + file.id,
                { alt: 'media', supportsAllDrives: 'true' },
                file.resourceKey ? file.id + '/' + file.resourceKey : undefined,
              )
            ).blob(),
        });
      }
      cursor = data.nextPageToken ?? '';
    } while (cursor);
  }
  return inputs;
}
