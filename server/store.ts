import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  makeGoals,
  type Album,
  type AlbumList,
  type FunctionName,
  type Member,
  type Photo,
  type Vote,
} from '../shared/domain.ts';
import type { Summary } from '../shared/api.ts';

export type AlbumRow = {
  id: string;
  title: string;
  owner: string;
  paid_at: string | null;
  expires_at: string | null;
  goals: string;
  function_names: string;
  revision: number;
  partner_id: string | null;
  face_consent: number;
  exported: number;
  collaborated: number;
  photo_limit: number;
  cleanup_at: string | null;
  face_epoch: number;
};
export type PreviewRow = {
  id: string;
  album_id: string;
  payload: string;
  digest: string;
  face_state: string;
};
export type Actor = {
  id: string;
  name: string;
  kind: 'organiser' | 'guest';
  albumId?: string;
  tokenHash: string;
};

const migration = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,salt TEXT NOT NULL,password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS albums(
 id TEXT PRIMARY KEY,title TEXT NOT NULL,owner TEXT NOT NULL REFERENCES accounts(id),paid_at TEXT,expires_at TEXT,
 goals TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,partner_id TEXT,face_consent INTEGER NOT NULL DEFAULT 0,face_epoch INTEGER NOT NULL DEFAULT 0,
 exported INTEGER NOT NULL DEFAULT 0,collaborated INTEGER NOT NULL DEFAULT 0,photo_limit INTEGER NOT NULL,cleanup_at TEXT,
 function_names TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS owner_albums ON albums(owner);
CREATE TABLE IF NOT EXISTS guests(id TEXT PRIMARY KEY,album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,name TEXT NOT NULL,side TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,actor TEXT NOT NULL,kind TEXT NOT NULL,album_id TEXT REFERENCES albums(id) ON DELETE CASCADE,expires TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY,album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,salt TEXT NOT NULL,pin_hash TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS photos(
 id TEXT PRIMARY KEY,album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,digest TEXT NOT NULL,
 payload TEXT NOT NULL,face_state TEXT NOT NULL DEFAULT 'pending',UNIQUE(album_id,digest));
CREATE TABLE IF NOT EXISTS votes(
 album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,list TEXT NOT NULL,
 photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,actor TEXT NOT NULL,
 decision TEXT,version INTEGER NOT NULL,PRIMARY KEY(album_id,list,photo_id,actor));
CREATE TABLE IF NOT EXISTS vote_ops(op_id TEXT PRIMARY KEY,album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,actor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS face_groups(
 id TEXT PRIMARY KEY,album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,name TEXT,embedding TEXT);
CREATE TABLE IF NOT EXISTS face_links(
 album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,person TEXT NOT NULL REFERENCES face_groups(id) ON DELETE CASCADE,
 photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,box TEXT NOT NULL,PRIMARY KEY(person,photo));
CREATE TABLE IF NOT EXISTS face_exclusions(
 album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,person TEXT NOT NULL REFERENCES face_groups(id) ON DELETE CASCADE,
 photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,PRIMARY KEY(person,photo));
CREATE TABLE IF NOT EXISTS stars(person TEXT NOT NULL REFERENCES face_groups(id) ON DELETE CASCADE,actor TEXT NOT NULL,PRIMARY KEY(person,actor));
CREATE TABLE IF NOT EXISTS finals(
 album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,list TEXT NOT NULL,revision INTEGER NOT NULL,
 photo_ids TEXT NOT NULL,approved_at TEXT NOT NULL,PRIMARY KEY(album_id,list,revision));
CREATE TABLE IF NOT EXISTS payments(provider TEXT NOT NULL,ref TEXT NOT NULL,album_id TEXT NOT NULL,actor TEXT NOT NULL,PRIMARY KEY(provider,ref));
CREATE TABLE IF NOT EXISTS checkout_orders(ref TEXT PRIMARY KEY,album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,provider TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS handoffs(token TEXT PRIMARY KEY,album_id TEXT NOT NULL UNIQUE REFERENCES albums(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS inquiries(
 album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,email TEXT NOT NULL,message TEXT NOT NULL,created TEXT NOT NULL,PRIMARY KEY(album_id,email));
CREATE TABLE IF NOT EXISTS metrics(key TEXT PRIMARY KEY,value INTEGER NOT NULL DEFAULT 0);
`;

export const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export const now = () => new Date().toISOString();

export class Store {
  readonly db: DatabaseSync;
  readonly media: string;
  private readonly subscribers = new Map<string, Set<() => void>>();

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.media = resolve(dir, 'previews');
    mkdirSync(this.media, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolve(dir, 'albums.sqlite'));
    this.db.exec(migration);
    this.tx(() => {
      if (
        !this.all<{ name: string }>('PRAGMA table_info(albums)').some(
          (column) => column.name === 'function_names',
        )
      )
        this.db.exec("ALTER TABLE albums ADD COLUMN function_names TEXT NOT NULL DEFAULT '[]'");
    });
  }

  get<T>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }

  all<T>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args) as T[];
  }

  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }

  tx<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  album(id: string) {
    return this.get<AlbumRow>('SELECT * FROM albums WHERE id=?', id);
  }

  makeAlbum(
    id: string,
    owner: string,
    title: string,
    limit: number,
    goals = makeGoals(),
    functionNames: FunctionName[] = [],
  ) {
    const result = this.run(
      'INSERT OR IGNORE INTO albums(id,owner,title,photo_limit,goals,function_names) VALUES(?,?,?,?,?,?)',
      id,
      owner,
      title,
      limit,
      JSON.stringify(goals),
      JSON.stringify(functionNames),
    );
    if (result.changes) this.metric('shared_started');
    return this.album(id)!;
  }

  summary(album: AlbumRow): Summary {
    return {
      id: album.id,
      title: album.title,
      paid: !!album.paid_at,
      expiresAt: album.expires_at,
      photos: this.get<{ n: number }>('SELECT count(*) AS n FROM photos WHERE album_id=?', album.id)!.n,
    };
  }

  metric(key: string) {
    this.run(
      'INSERT INTO metrics(key,value) VALUES(?,1) ON CONFLICT(key) DO UPDATE SET value=value+1',
      key,
    );
  }

  readVote(album: string, list: AlbumList, photoId: string, memberId: string): Vote {
    const row = this.get<Pick<Vote, 'decision' | 'version'>>(
      'SELECT decision,version FROM votes WHERE album_id=? AND list=? AND photo_id=? AND actor=?',
      album,
      list,
      photoId,
      memberId,
    );
    return { list, photoId, memberId, decision: row?.decision ?? null, version: row?.version ?? 0 };
  }

  snapshot(album: AlbumRow, actor: Actor): Album {
    const owner = actor.kind === 'organiser';
    const ownerName = this.get<{ name: string }>(
      'SELECT name FROM accounts WHERE id=?',
      album.owner,
    )!.name;
    const guests = this.all<Omit<Member, 'role'>>(
      'SELECT id,name,side FROM guests WHERE album_id=? ORDER BY rowid',
      album.id,
    );
    const rows = this.all<PreviewRow>('SELECT * FROM photos WHERE album_id=? ORDER BY rowid', album.id);
    const photos = rows.map((row) => {
      const photo = JSON.parse(row.payload) as Photo;
      const preview = `/api/albums/${album.id}/previews/${row.id}`;
      return owner
        ? { ...photo, preview }
        : { ...photo, digest: '', source: '', relativePath: '', sourceRef: '', preview };
    });
    const groups = this.all<{ id: string; name: string | null; starred: number }>(
      'SELECT g.id,g.name,s.actor IS NOT NULL AS starred FROM face_groups g LEFT JOIN stars s ON s.person=g.id AND s.actor=? WHERE g.album_id=? ORDER BY g.rowid',
      actor.id,
      album.id,
    );
    const links = new Map<string, string[]>();
    for (const { person, photo } of this.all<{ person: string; photo: string }>(
      'SELECT person,photo FROM face_links WHERE album_id=?',
      album.id,
    )) {
      if (!links.has(person)) links.set(person, []);
      links.get(person)!.push(photo);
    }
    const ownAndSharedVotes = this.all<Vote>(
      "SELECT list,photo_id AS photoId,actor AS memberId,decision,version FROM votes WHERE album_id=? AND (decision='yes' OR actor=?)",
      album.id,
      actor.id,
    );
    const finals = this.all<{
      list: AlbumList;
      revision: number;
      photo_ids: string;
      approved_at: string;
    }>('SELECT * FROM finals WHERE album_id=? ORDER BY revision', album.id);
    return {
      id: album.id,
      title: album.title,
      ownerId: album.owner,
      mode: 'shared',
      expiresAt: album.expires_at,
      partnerId: album.partner_id,
      faceConsent: !!album.face_consent,
      revision: album.revision,
      photos,
      faceProgress: {
        scanned: rows.filter((row) => row.face_state === 'done').length,
        total: rows.length,
        failed: rows.filter((row) => row.face_state === 'failed').length,
      },
      votes: ownAndSharedVotes,
      goals: JSON.parse(album.goals),
      functionNames: JSON.parse(album.function_names),
      members: [
        { id: album.owner, name: ownerName, side: null, role: 'organiser' },
        ...guests.map((g) => ({ ...g, role: 'guest' as const })),
      ],
      people: groups
        .filter((g) => links.has(g.id))
        .map((g) => ({
          id: g.id,
          name: g.name,
          starred: !!g.starred,
          photoIds: links.get(g.id)!,
          cover: '/api/albums/' + album.id + '/faces/' + g.id,
        })),
      finals: Object.fromEntries(
        finals.map((f) => [
          f.list,
          { revision: f.revision, photoIds: JSON.parse(f.photo_ids), approvedAt: f.approved_at },
        ]),
      ),
    };
  }

  changed(id: string) {
    this.run('UPDATE albums SET revision=revision+1 WHERE id=?', id);
    this.emit(id);
  }

  private emit(id: string) {
    for (const callback of this.subscribers.get(id) ?? []) callback();
  }

  listen(id: string, callback: () => void) {
    const subscribers = this.subscribers.get(id) ?? new Set();
    this.subscribers.set(id, subscribers);
    subscribers.add(callback);
    return () => {
      subscribers.delete(callback);
      if (!subscribers.size) this.subscribers.delete(id);
    };
  }

  mediaPath(album: string, photo?: string) {
    return photo ? resolve(this.media, album, photo + '.jpg') : resolve(this.media, album);
  }

  private purge(id: string) {
    // Delete the bytes before the final database removal so a filesystem failure can be retried.
    this.run('UPDATE albums SET cleanup_at=? WHERE id=? AND cleanup_at IS NULL', now(), id);
    this.emit(id);
    rmSync(this.mediaPath(id), { recursive: true, force: true });
    this.run('DELETE FROM albums WHERE id=?', id);
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  deleteAlbum(id: string) {
    this.purge(id);
  }

  expire() {
    for (const { id } of this.all<{ id: string }>(
      'SELECT id FROM albums WHERE cleanup_at IS NOT NULL OR expires_at <= ?',
      now(),
    )) {
      this.purge(id);
    }
    this.run('DELETE FROM sessions WHERE expires<=?', now());
    this.run('DELETE FROM invites WHERE created<?', new Date(Date.now() - 30 * 86400000).toISOString());
  }
}
