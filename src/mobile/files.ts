import { Directory, File, Paths } from 'expo-file-system';
import * as Picker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import * as Crypto from 'expo-crypto';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { makeKit } from '../../shared/kit.ts';
import { eventFromPath, type AlbumList, type Photo } from '../../shared/domain.ts';
import type { MobileStore } from './store.ts';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
export function albumDir(kind: 'offline' | 'exports' | 'local-previews', album: string) {
  const dir = new Directory(Paths.document, kind, album);
  dir.create({ intermediates: true, idempotent: true });
  return dir;
}

export function purgeImages(id: string) {
  for (const kind of ['offline', 'exports', 'local-previews']) {
    const dir = new Directory(Paths.document, kind, id);
    if (dir.exists) dir.delete();
  }
}

export async function pickFromLibrary(store: MobileStore, album: string) {
  const response = await Picker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    quality: 1,
    preferredAssetRepresentationMode: Picker.UIImagePickerPreferredAssetRepresentationMode.Current,
  });
  if (response.canceled) return false;
  await store.enqueue(
    album,
    response.assets.map((asset) => ({
      uri: asset.uri,
      name: asset.fileName || new File(asset.uri).name,
      ref: asset.assetId ?? null,
    })),
  );
  return true;
}

export async function hashPhoto(file: File) {
  const handle = file.open();
  const hash = sha256.create();
  let index = 0;
  try {
    for (;;) {
      const bytes = handle.readBytes(256 * 1024);
      if (!bytes.length) break;
      hash.update(bytes);
      if (++index % 4 === 0) await tick();
      if (bytes.length < 256 * 1024) break;
    }
  } finally {
    handle.close();
  }
  if (!index) throw new Error('This original is missing or empty.');
  return bytesToHex(hash.digest());
}

async function previewPhoto(file: File, album: string, digest: string) {
  const out = new File(albumDir('local-previews', album), digest + '.jpg');
  if (out.exists) return out.uri;
  // Render once to inspect orientation-aware dimensions, then scale without stretching.
  const context = ImageManipulator.manipulate(file.uri);
  try {
    const ref = await context.renderAsync();
    const { width, height } = ref;
    ref.release();
    for (const limit of [1400, 1000, 720, 540]) {
      if (limit < Math.max(width, height))
        context.resize(width > height ? { width: limit } : { height: limit });
      const image = await context.renderAsync();
      try {
        const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.72 });
        const output = new File(saved.uri);
        if (output.size <= 300_000) {
          output.move(out);
          return out.uri;
        }
        output.delete();
      } finally {
        image.release();
      }
    }
    throw new Error('This image could not be reduced to a 300 KB preview.');
  } finally {
    context.release();
  }
}

const imports = new Map<string, Promise<void>>();
export function processImports(store: MobileStore, album: string) {
  const existing = imports.get(album);
  if (existing) return existing;
  const work = (async () => {
    for (;;) {
      const job = await store.nextJob(album);
      if (!job) return;
      try {
        const original = new File(job.uri);
        const digest = await hashPhoto(original);
        const preview = await previewPhoto(original, album, digest);
        await store.finishJob(job, {
          id: Crypto.randomUUID(),
          digest,
          filename: job.name,
          source: 'Photo library',
          relativePath: job.name,
          sourceRef: job.ref ?? undefined,
          preview,
          event: eventFromPath(job.name),
          original: original.uri,
        });
      } catch (error) {
        await store.failJob(job.id, error instanceof Error ? error.message : 'Select this photo again.');
      }
      await tick();
    }
  })().finally(() => {
    imports.delete(album);
  });
  imports.set(album, work);
  return work;
}

export function originalAvailable(photo: Photo) {
  try {
    return !!photo.original && new File(photo.original).exists;
  } catch {
    return false;
  }
}

export async function exportKit(
  id: string,
  list: AlbumList,
  revision: number,
  photos: Photo[],
  inquiry?: string,
) {
  const missing = photos.filter((photo) => !originalAvailable(photo)).map((photo) => photo.filename);
  const file = new File(
    albumDir('exports', id),
    'Wedding-Photographer-Kit-' + list.replace(/[^A-Za-z]+/g, '-') + '-v' + revision + '.zip',
  );
  if (!file.exists) file.create();
  file.write(makeKit(photos, list, inquiry));
  if (await Sharing.isAvailableAsync())
    await Sharing.shareAsync(file.uri, {
      mimeType: 'application/zip',
      UTI: 'public.zip-archive',
      dialogTitle: 'Send photographer kit',
    });
  return { missing, uri: file.uri };
}
