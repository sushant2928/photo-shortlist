import type * as SQLite from 'expo-sqlite';
import {
  albumFunctions,
  localActor,
  makeGoals,
  withFunctionName,
  type Album,
  type AlbumList,
  type Decision,
  type Final,
  type Goal,
  type Photo,
  type Vote,
  type WeddingFunction,
} from '../../shared/domain.ts';

export type AlbumRecord = {
  id: string;
  title: string;
  owner: string;
  mode: Album['mode'];
  data: string;
};
export type Job = {
  id: string;
  album: string;
  uri: string;
  name: string;
  ref: string | null;
  error: string | null;
};
type StoredVote = Vote & { album: string; op: string | null };

const schema = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS albums(id TEXT PRIMARY KEY,title TEXT NOT NULL,owner TEXT NOT NULL,mode TEXT NOT NULL,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,album TEXT NOT NULL,digest TEXT NOT NULL,data TEXT NOT NULL,uploaded INTEGER NOT NULL DEFAULT 0,UNIQUE(album,digest));
CREATE INDEX IF NOT EXISTS files_album ON files(album);
CREATE TABLE IF NOT EXISTS previews(album TEXT NOT NULL,photo TEXT NOT NULL,uri TEXT NOT NULL,PRIMARY KEY(album,photo));
CREATE TABLE IF NOT EXISTS import_jobs(id TEXT PRIMARY KEY,album TEXT NOT NULL,uri TEXT NOT NULL,name TEXT NOT NULL,ref TEXT,error TEXT);
CREATE TABLE IF NOT EXISTS decisions(album TEXT NOT NULL,list TEXT NOT NULL,photo TEXT NOT NULL,actor TEXT NOT NULL,decision TEXT,version INTEGER NOT NULL,op TEXT,PRIMARY KEY(album,list,photo,actor));
CREATE TABLE IF NOT EXISTS action_history(id INTEGER PRIMARY KEY,album TEXT NOT NULL,list TEXT NOT NULL,photo TEXT NOT NULL,actor TEXT NOT NULL,previous TEXT);
CREATE TABLE IF NOT EXISTS positions(album TEXT NOT NULL,list TEXT NOT NULL,actor TEXT NOT NULL,photo TEXT NOT NULL,PRIMARY KEY(album,list,actor));
CREATE TABLE IF NOT EXISTS final_transfers(album TEXT NOT NULL,list TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(album,list));
`;

export class MobileStore {
  private queue: Promise<unknown> = Promise.resolve();
  private version = 0;
  private listeners = new Set<() => void>();

  constructor(
    readonly db: SQLite.SQLiteDatabase,
    private readonly uuid: () => string,
  ) {}

  listen = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  revision = () => this.version;
  change() {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  private write<T>(fn: (tx: SQLite.SQLiteDatabase) => Promise<T>, notify = true) {
    const result = this.queue.then(async () => {
      let value!: T;
      await this.db.withExclusiveTransactionAsync(async (tx) => {
        value = await fn(tx);
      });
      if (notify) this.change();
      return value;
    });
    this.queue = result.catch(() => {});
    return result;
  }

  init() {
    return this.db.execAsync(schema);
  }

  records(owner?: string) {
    return this.db.getAllAsync<AlbumRecord>(
      "SELECT id,title,owner,mode,data FROM albums WHERE mode='local' OR owner=? ORDER BY rowid DESC",
      owner ?? '',
    );
  }

  record(id: string) {
    return this.db.getFirstAsync<AlbumRecord>('SELECT * FROM albums WHERE id=?', id);
  }

  async create(title: string, target: number) {
    const id = this.uuid();
    const data: Album = {
      id,
      title,
      mode: 'local',
      ownerId: localActor,
      expiresAt: null,
      faceConsent: false,
      partnerId: null,
      revision: 0,
      photos: [],
      people: [],
      votes: [],
      members: [{ id: localActor, name: 'You', role: 'organiser', side: null }],
      goals: makeGoals(target),
      finals: {},
    };
    await this.write((tx) =>
      tx.runAsync(
        'INSERT INTO albums VALUES(?,?,?,?,?)',
        id,
        title,
        localActor,
        'local',
        JSON.stringify(data),
      ),
    );
    return id;
  }

  async album(id: string): Promise<Album | null> {
    const record = await this.record(id);
    if (!record) return null;
    const result: Album = JSON.parse(record.data);
    if (result.expiresAt && Date.parse(result.expiresAt) <= Date.now()) return null;
    const files = await this.db.getAllAsync<{ data: string }>(
      'SELECT data FROM files WHERE album=? ORDER BY rowid',
      id,
    );
    const previews = await this.db.getAllAsync<{ photo: string; uri: string }>(
      'SELECT photo,uri FROM previews WHERE album=?',
      id,
    );
    const cache = new Map(previews.map((p) => [p.photo, p.uri]));
    const assetMap = new Map(
      files.map((f) => {
        const item = JSON.parse(f.data) as Photo;
        return [item.id, item];
      }),
    );
    if (record.mode === 'local') result.photos = Array.from(assetMap.values());
    else {
      const remote = new Set(result.photos.map((p) => p.id));
      result.photos = [
        ...result.photos.map((photo) => {
          const local = assetMap.get(photo.id);
          return {
            ...photo,
            preview: cache.get(photo.id) ?? local?.preview ?? photo.preview,
            original: local?.original,
          };
        }),
        ...Array.from(assetMap.values()).filter((p) => !remote.has(p.id)),
      ];
    }
    const decisions = await this.db.getAllAsync<StoredVote>(
      `SELECT album,list,photo AS photoId,actor AS memberId,decision,version,op
      FROM decisions WHERE album=? AND actor=?`,
      id,
      record.owner,
    );
    const aggregated = new Map(result.votes.map((v) => [v.list + ':' + v.photoId + ':' + v.memberId, v]));
    for (const vote of decisions) {
      const key = vote.list + ':' + vote.photoId + ':' + vote.memberId;
      if (vote.op || !aggregated.has(key) || vote.version >= aggregated.get(key)!.version)
        aggregated.set(key, vote);
    }
    result.votes = Array.from(aggregated.values());
    return result;
  }

  async enqueue(id: string, photos: { uri: string; name: string; ref: string | null }[]) {
    await this.write(async (tx) => {
      for (const photo of photos)
        await tx.runAsync(
          'INSERT INTO import_jobs(id,album,uri,name,ref) VALUES(?,?,?,?,?)',
          this.uuid(),
          id,
          photo.uri,
          photo.name,
          photo.ref,
        );
    });
  }

  nextJob(album: string) {
    return this.db.getFirstAsync<Job>(
      'SELECT * FROM import_jobs WHERE album=? AND error IS NULL ORDER BY rowid LIMIT 1',
      album,
    );
  }

  finishJob(job: Job, photo: Photo) {
    return this.write(async (tx) => {
      const dupe = await tx.getFirstAsync<{ data: string }>(
        'SELECT data FROM files WHERE album=? AND digest=?',
        job.album,
        photo.digest,
      );
      if (dupe) {
        const previous = JSON.parse(dupe.data) as Photo;
        await tx.runAsync(
          'UPDATE files SET data=? WHERE id=?',
          JSON.stringify({ ...previous, original: photo.original }),
          previous.id,
        );
      } else
        await tx.runAsync(
          'INSERT INTO files(id,album,digest,data) VALUES(?,?,?,?)',
          photo.id,
          job.album,
          photo.digest,
          JSON.stringify(photo),
        );
      await tx.runAsync('DELETE FROM import_jobs WHERE id=?', job.id);
    });
  }

  failJob(id: string, error: string) {
    return this.write((tx) => tx.runAsync('UPDATE import_jobs SET error=? WHERE id=?', error, id));
  }

  jobErrors(album: string) {
    return this.db.getAllAsync<Job>(
      'SELECT * FROM import_jobs WHERE album=? AND error IS NOT NULL',
      album,
    );
  }

  async setDecision(id: string, list: AlbumList, photo: string, actor: string, decision: Decision) {
    await this.write(async (tx) => {
      const base = await this.voteBase(tx, id, list, photo, actor);
      if (base.decision === decision) return;
      await tx.runAsync(
        'INSERT INTO action_history(album,list,photo,actor,previous) VALUES(?,?,?,?,?)',
        id,
        list,
        photo,
        actor,
        base.decision,
      );
      await this.updateVote(tx, id, list, photo, actor, decision, base.version);
      await tx.runAsync('INSERT OR REPLACE INTO positions VALUES(?,?,?,?)', id, list, actor, photo);
    });
  }

  private async voteBase(
    tx: SQLite.SQLiteDatabase,
    id: string,
    list: AlbumList,
    photo: string,
    actor: string,
  ) {
    const cached = await tx.getFirstAsync<{ decision: Decision; op: string | null; version: number }>(
      'SELECT decision,op,version FROM decisions WHERE album=? AND list=? AND photo=? AND actor=?',
      id,
      list,
      photo,
      actor,
    );
    const record = await tx.getFirstAsync<{ data: string }>('SELECT data FROM albums WHERE id=?', id);
    const synced = record
      ? (JSON.parse(record.data) as Album).votes.find(
          (v) => v.list === list && v.photoId === photo && v.memberId === actor,
        )
      : undefined;
    if (cached && (cached.op || cached.version >= (synced?.version ?? 0))) return cached;
    return synced ?? { decision: null, version: 0 };
  }

  private updateVote(
    tx: SQLite.SQLiteDatabase,
    id: string,
    list: AlbumList,
    photo: string,
    actor: string,
    decision: Decision,
    version: number,
  ) {
    return tx.runAsync(
      `INSERT INTO decisions VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(album,list,photo,actor) DO UPDATE SET decision=excluded.decision,version=excluded.version,op=excluded.op`,
      id,
      list,
      photo,
      actor,
      decision,
      version,
      actor === localActor ? null : this.uuid(),
    );
  }

  async undo(id: string, list: AlbumList, actor: string) {
    return this.write(async (tx) => {
      const last = await tx.getFirstAsync<{ id: number; photo: string; previous: Decision }>(
        'SELECT id,photo,previous FROM action_history WHERE album=? AND list=? AND actor=? ORDER BY id DESC LIMIT 1',
        id,
        list,
        actor,
      );
      if (!last) return null;
      const base = await this.voteBase(tx, id, list, last.photo, actor);
      await this.updateVote(tx, id, list, last.photo, actor, last.previous, base.version);
      await tx.runAsync('DELETE FROM action_history WHERE id=?', last.id);
      await tx.runAsync('INSERT OR REPLACE INTO positions VALUES(?,?,?,?)', id, list, actor, last.photo);
      return last.photo;
    });
  }

  position(id: string, list: AlbumList, actor: string) {
    return this.db.getFirstAsync<{ photo: string }>(
      'SELECT photo FROM positions WHERE album=? AND list=? AND actor=?',
      id,
      list,
      actor,
    );
  }

  remember(id: string, list: AlbumList, actor: string, photo: string) {
    return this.write(
      (tx) => tx.runAsync('INSERT OR REPLACE INTO positions VALUES(?,?,?,?)', id, list, actor, photo),
      false,
    );
  }

  async goal(id: string, list: AlbumList, goal: Goal) {
    await this.write(async (tx) => {
      const record = await tx.getFirstAsync<AlbumRecord>('SELECT * FROM albums WHERE id=?', id);
      if (!record) return;
      const current = JSON.parse(record.data) as Album;
      current.goals[list] = goal;
      await tx.runAsync('UPDATE albums SET data=? WHERE id=?', JSON.stringify(current), id);
    });
  }

  async function(id: string, photo: string, event: WeddingFunction) {
    await this.write(async (tx) => {
      const album = await tx.getFirstAsync<AlbumRecord>('SELECT * FROM albums WHERE id=?', id);
      if (!album || !albumFunctions(JSON.parse(album.data)).some((item) => item.id === event))
        throw new Error('Choose a function from this album.');
      const record = await tx.getFirstAsync<{ data: string }>(
        'SELECT data FROM files WHERE id=? AND album=?',
        photo,
        id,
      );
      if (!record) return;
      const data: Photo = JSON.parse(record.data);
      await tx.runAsync('UPDATE files SET data=? WHERE id=?', JSON.stringify({ ...data, event }), photo);
    });
  }

  saveFunctionName(id: string, functionId: WeddingFunction, name: string) {
    return this.write(async (tx) => {
      const record = await tx.getFirstAsync<AlbumRecord>('SELECT * FROM albums WHERE id=?', id);
      if (record?.mode !== 'local') throw new Error('This album is unavailable.');
      const album = JSON.parse(record.data) as Album;
      album.functionNames = withFunctionName(album, functionId, name);
      await tx.runAsync('UPDATE albums SET data=? WHERE id=?', JSON.stringify(album), id);
    });
  }

  async approve(id: string, list: AlbumList, photoIds: string[]): Promise<Final> {
    return this.write(async (tx) => {
      const record = await tx.getFirstAsync<AlbumRecord>('SELECT * FROM albums WHERE id=?', id);
      if (!record || !photoIds.length) throw new Error('Choose photos before approving.');
      const document: Album = JSON.parse(record.data);
      const final = {
        revision: (document.finals[list]?.revision ?? 0) + 1,
        photoIds: [...new Set(photoIds)],
        approvedAt: new Date().toISOString(),
      };
      document.finals[list] = final;
      await tx.runAsync('UPDATE albums SET data=? WHERE id=?', JSON.stringify(document), id);
      return final;
    });
  }

  snapshot(album: Album, actor: string) {
    return this.write(async (tx) => {
      const old = await tx.getFirstAsync<AlbumRecord>('SELECT * FROM albums WHERE id=?', album.id);
      if (old?.mode === 'shared' && (JSON.parse(old.data) as Album).revision >= album.revision) return;
      if (old?.mode === 'local') {
        const offline = JSON.parse(old.data) as Album;
        // Already approved local selections remain available until the server confirms their migrated versions.
        for (const list of Object.keys(offline.finals) as AlbumList[]) {
          if (!album.finals[list] && offline.finals[list]) {
            album.finals[list] = offline.finals[list];
            await tx.runAsync(
              'INSERT OR REPLACE INTO final_transfers VALUES(?,?,?)',
              album.id,
              list,
              JSON.stringify(offline.finals[list]),
            );
          }
        }
        const localVotes = await tx.getAllAsync<{ list: AlbumList; photo: string }>(
          'SELECT list,photo FROM decisions WHERE album=? AND actor=?',
          album.id,
          localActor,
        );
        for (const vote of localVotes)
          await tx.runAsync(
            'UPDATE decisions SET actor=?,version=0,op=? WHERE album=? AND list=? AND photo=? AND actor=?',
            actor,
            this.uuid(),
            album.id,
            vote.list,
            vote.photo,
            localActor,
          );
        await tx.runAsync(
          'UPDATE action_history SET actor=? WHERE album=? AND actor=?',
          actor,
          album.id,
          localActor,
        );
        await tx.runAsync(
          'UPDATE positions SET actor=? WHERE album=? AND actor=?',
          actor,
          album.id,
          localActor,
        );
      }
      for (const move of await tx.getAllAsync<{ list: AlbumList; data: string }>(
        'SELECT list,data FROM final_transfers WHERE album=?',
        album.id,
      )) {
        if (!album.finals[move.list]) album.finals[move.list] = JSON.parse(move.data);
      }
      await tx.runAsync(
        `INSERT INTO albums VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        title=excluded.title,owner=excluded.owner,mode=excluded.mode,data=excluded.data`,
        album.id,
        album.title,
        actor,
        'shared',
        JSON.stringify(album),
      );
      await tx.runAsync(
        'DELETE FROM decisions WHERE album=? AND actor=? AND op IS NULL',
        album.id,
        actor,
      );
    });
  }

  pending(id: string, actor: string) {
    return this.db.getAllAsync<StoredVote>(
      `SELECT album,list,photo AS photoId,actor AS memberId,decision,version,op
      FROM decisions WHERE album=? AND actor=? AND op IS NOT NULL`,
      id,
      actor,
    );
  }

  completeVote(sent: StoredVote, vote: Vote, applied: boolean) {
    return this.write(async (tx) => {
      if (applied)
        await tx.runAsync(
          'UPDATE decisions SET version=? WHERE album=? AND list=? AND photo=? AND actor=?',
          vote.version,
          sent.album,
          sent.list,
          sent.photoId,
          sent.memberId,
        );
      await tx.runAsync(
        'UPDATE decisions SET version=?,decision=?,op=NULL WHERE album=? AND list=? AND photo=? AND actor=? AND op=?',
        vote.version,
        vote.decision,
        sent.album,
        sent.list,
        sent.photoId,
        sent.memberId,
        sent.op,
      );
    });
  }

  toUpload(id: string) {
    return this.db.getAllAsync<{ data: string }>(
      'SELECT data FROM files WHERE album=? AND uploaded=0 ORDER BY rowid',
      id,
    );
  }

  pendingFinals(id: string) {
    return this.db.getAllAsync<{ list: AlbumList; data: string }>(
      'SELECT list,data FROM final_transfers WHERE album=?',
      id,
    );
  }

  finishFinalTransfer(id: string, list: AlbumList) {
    return this.write((tx) =>
      tx.runAsync('DELETE FROM final_transfers WHERE album=? AND list=?', id, list),
    );
  }

  cachePreview(id: string, photo: string, uri: string) {
    return this.write((tx) =>
      tx.runAsync('INSERT OR REPLACE INTO previews VALUES(?,?,?)', id, photo, uri),
    );
  }

  resetPreview(id: string, photo: string) {
    return this.write((tx) => tx.runAsync('DELETE FROM previews WHERE album=? AND photo=?', id, photo));
  }

  transferDone(id: string, local: Photo, canonical: string) {
    return this.write(async (tx) => {
      if (canonical !== local.id) {
        const existing = await tx.getFirstAsync<{ id: string }>(
          'SELECT id FROM files WHERE id=?',
          canonical,
        );
        if (existing) await tx.runAsync('DELETE FROM files WHERE id=?', local.id);
        else
          await tx.runAsync(
            'UPDATE files SET id=?,data=?,uploaded=1 WHERE id=?',
            canonical,
            JSON.stringify({ ...local, id: canonical }),
            local.id,
          );
        await tx.runAsync(
          'UPDATE OR IGNORE decisions SET photo=? WHERE album=? AND photo=?',
          canonical,
          id,
          local.id,
        );
        await tx.runAsync('DELETE FROM decisions WHERE album=? AND photo=?', id, local.id);
        await tx.runAsync(
          'UPDATE positions SET photo=? WHERE album=? AND photo=?',
          canonical,
          id,
          local.id,
        );
        await tx.runAsync(
          'UPDATE action_history SET photo=? WHERE album=? AND photo=?',
          canonical,
          id,
          local.id,
        );
        for (const item of await tx.getAllAsync<{ list: AlbumList; data: string }>(
          'SELECT list,data FROM final_transfers WHERE album=?',
          id,
        )) {
          const final = JSON.parse(item.data) as Final;
          final.photoIds = Array.from(
            new Set(final.photoIds.map((photo) => (photo === local.id ? canonical : photo))),
          );
          await tx.runAsync(
            'UPDATE final_transfers SET data=? WHERE album=? AND list=?',
            JSON.stringify(final),
            id,
            item.list,
          );
        }
      } else await tx.runAsync('UPDATE files SET uploaded=1 WHERE id=? AND album=?', local.id, id);
    });
  }

  remove(id: string) {
    return this.write(async (tx) => {
      for (const table of [
        'files',
        'previews',
        'import_jobs',
        'decisions',
        'action_history',
        'positions',
        'final_transfers',
      ]) {
        await tx.runAsync('DELETE FROM ' + table + ' WHERE album=?', id);
      }
      await tx.runAsync('DELETE FROM albums WHERE id=?', id);
    });
  }
}
