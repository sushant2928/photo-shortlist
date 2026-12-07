import { File } from 'expo-file-system';
import { Api, ApiError, type Session } from '../../shared/api.ts';
import type { Album, Final, Photo } from '../../shared/domain.ts';
import type { MobileStore } from './store.ts';
import { albumDir, purgeImages } from './files.ts';

export type MobileAccount = { member: Session; token: string };
export const endpoint = (process.env.EXPO_PUBLIC_API_URL || '').replace(/\/$/, '');

export class MobileCloud {
  readonly api: Api;
  private active = new Map<string, Promise<number>>();

  constructor(
    readonly store: MobileStore,
    readonly account: MobileAccount | null,
  ) {
    this.api = new Api(endpoint, () => this.account?.token ?? null);
  }

  async update(id: string) {
    const album = await this.api.album(id);
    if (album && this.account) await this.store.snapshot(album, this.account.member.id);
    return album;
  }

  async pullAlbums() {
    if (!this.account || !endpoint) return;
    const items = await this.api.albums();
    for (const record of await this.store.records(this.account.member.id)) {
      if (record.mode === 'shared' && !items.some((row) => row.id === record.id)) {
        await this.store.remove(record.id);
        purgeImages(record.id);
      }
    }
    for (const item of items) {
      if (!item.paid) continue;
      const current = await this.store.record(item.id);
      const revision =
        current?.mode === 'shared' ? (JSON.parse(current.data) as Album).revision : undefined;
      const album = await this.api.album(item.id, revision);
      if (album) await this.store.snapshot(album, this.account.member.id);
    }
  }

  async openDraft(album: Album) {
    if (!endpoint || !this.account) throw new Error('Sign in to set up shared access.');
    return this.api.create(album.id, album.title, album.goals, album.functionNames);
  }

  async refresh(id: string, status?: (value: string) => void) {
    const existing = this.active.get(id);
    if (existing) return existing;
    const task = this.synchronize(id, status).finally(() => this.active.delete(id));
    this.active.set(id, task);
    return task;
  }

  private async synchronize(id: string, status?: (value: string) => void) {
    if (!endpoint || !this.account) return 0;
    const member = this.account.member.id;
    const current = await this.store.record(id);
    if (current?.mode === 'local' || current?.owner !== member) return 0;
    try {
      const local = JSON.parse(current.data) as Album;
      const fresh = await this.api.album(id, local.revision);
      if (fresh) await this.store.snapshot(fresh, member);
      const upload = await this.store.toUpload(id);
      let processed = 0;
      for (const item of upload) {
        const photo = JSON.parse(item.data) as Photo;
        status?.('Uploading previews ' + (processed + 1) + ' of ' + upload.length);
        const file = new File(photo.preview);
        if (!file.exists) throw new Error('A phone preview is missing. Re-select the photos and retry.');
        const { id: canonical } = await this.api.upload(
          id,
          {
            id: photo.id,
            digest: photo.digest,
            filename: photo.filename,
            source: photo.source,
            relativePath: photo.relativePath,
            sourceRef: photo.sourceRef,
            event: photo.event,
          },
          await file.bytes(),
        );
        await this.store.transferDone(id, photo, canonical);
        processed++;
      }

      let conflicts = 0;
      for (let pass = 0; pass < 5; pass++) {
        const edits = await this.store.pending(id, member);
        if (!edits.length) break;
        for (const edit of edits) {
          const { vote, applied } = await this.api.vote(id, {
            photoId: edit.photoId,
            list: edit.list,
            decision: edit.decision,
            baseVersion: edit.version,
            opId: edit.op!,
          });
          if (!applied) conflicts++;
          await this.store.completeVote(edit, vote, applied);
        }
      }
      if (processed) status?.('');
      const moves = await this.store.pendingFinals(id);
      let after = await this.api.album(id, moves.length ? undefined : (fresh ?? local).revision);
      for (const move of moves) {
        if (!after?.finals[move.list])
          await this.api.approve(id, move.list, (JSON.parse(move.data) as Final).photoIds);
        await this.store.finishFinalTransfer(id, move.list);
      }
      if (moves.length) after = await this.api.album(id);
      if (after) await this.store.snapshot(after, member);
      return conflicts;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        // A photo can still be pending on the server. Check album access before clearing the cache.
        try {
          await this.api.album(id);
        } catch (access) {
          if (access instanceof ApiError && access.status === 404) {
            await this.store.remove(id);
            purgeImages(id);
          }
        }
      }
      throw error;
    }
  }

  headers() {
    return this.account ? { Authorization: 'Bearer ' + this.account.token } : undefined;
  }

  source(photo: { preview: string }) {
    return photo.preview.startsWith('/api/')
      ? { uri: this.api.url(photo.preview), headers: this.headers() }
      : { uri: photo.preview };
  }

  async download(album: Album, progress: (n: number) => void) {
    const files = album.photos.filter((p) => p.preview.startsWith('/api/'));
    const folder = albumDir('offline', album.id);
    let n = 0;
    for (const photo of files) {
      const file = new File(folder, photo.id + '.jpg');
      if (!file.exists) {
        try {
          await File.downloadFileAsync(this.api.url(photo.preview), file, {
            headers: this.headers(),
            idempotent: true,
          });
        } catch (error) {
          if (file.exists) file.delete();
          throw error;
        }
      }
      await this.store.cachePreview(album.id, photo.id, file.uri);
      progress(++n);
    }
  }
}
