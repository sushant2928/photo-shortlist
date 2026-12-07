import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import type { AppConfig } from './config.ts';
import { HttpError } from './payments.ts';
import { randomToken, sha, type Actor, type Store } from './store.ts';

const derive = promisify(scrypt);
type Account = { id: string; name: string; salt: string; password: string };
const ownerCookie = 'wedding_session';
const guestCookie = (id: string) => 'wedding_guest_' + id.replaceAll('-', '');

function cookie(req: Request, name: string) {
  const field = req.headers.cookie?.split('; ').find((v) => v.startsWith(name + '='));
  return field?.slice(name.length + 1);
}

function bearer(req: Request) {
  return req.get('authorization')?.match(/^Bearer ([\w-]+)$/)?.[1];
}

export function actor(store: Store, req: Request, albumId?: string): Actor | undefined {
  const read = (secret?: string) => {
    if (!secret) return undefined;
    const hit = store.get<{ actor: string; kind: Actor['kind']; album_id: string | null }>(
      'SELECT actor,kind,album_id FROM sessions WHERE hash=? AND expires>?',
      sha(secret),
      new Date().toISOString(),
    );
    if (!hit) return undefined;
    const person = store.get<{ name: string }>(
      hit.kind === 'guest'
        ? 'SELECT name FROM guests WHERE id=?'
        : 'SELECT name FROM accounts WHERE id=?',
      hit.actor,
    );
    if (!person) return undefined;
    return {
      id: hit.actor,
      name: person.name,
      kind: hit.kind,
      ...(hit.album_id ? { albumId: hit.album_id } : {}),
      tokenHash: sha(secret),
    };
  };
  const owner = read(bearer(req) || cookie(req, ownerCookie));
  if (albumId) {
    if (owner && store.album(albumId)?.owner === owner.id) return owner;
    return read(cookie(req, guestCookie(albumId)));
  }
  return owner;
}

export function organiser(store: Store, req: Request) {
  const member = actor(store, req);
  if (member?.kind !== 'organiser') throw new HttpError(401, 'Sign in as the organiser.');
  return member;
}

export function sessionCookie(
  store: Store,
  config: AppConfig,
  response: Response,
  member: { id: string; kind: Actor['kind']; albumId?: string },
) {
  const secret = randomToken();
  const maxAge = (member.kind === 'organiser' ? 30 : 365) * 86_400_000;
  store.run(
    'INSERT INTO sessions VALUES(?,?,?,?,?)',
    sha(secret),
    member.id,
    member.kind,
    member.albumId ?? null,
    new Date(Date.now() + maxAge).toISOString(),
  );
  response.cookie(member.albumId ? guestCookie(member.albumId) : ownerCookie, secret, {
    maxAge,
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/',
  });
  return secret;
}

export async function credentials(store: Store, body: Record<string, unknown>, create: boolean) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    password.length < 10 ||
    password.length > 128
  ) {
    throw new HttpError(400, 'Enter a valid email and a password from 10 to 128 characters.');
  }
  const existing = store.get<Account>('SELECT id,name,salt,password FROM accounts WHERE email=?', email);
  const salt = existing?.salt ?? randomBytes(16).toString('hex');
  const actual = (await derive(password, salt, 32)) as Buffer;
  if (create) {
    if (!name || name.length > 60) throw new HttpError(400, 'Enter a name of up to 60 characters.');
    if (existing) throw new HttpError(409, 'This email is already registered. Sign in.');
    const id = crypto.randomUUID();
    const result = store.run(
      'INSERT OR IGNORE INTO accounts VALUES(?,?,?,?,?)',
      id,
      email,
      name,
      salt,
      actual.toString('hex'),
    );
    if (!result.changes) throw new HttpError(409, 'This email is already registered. Sign in.');
    return { id, name, kind: 'organiser' as const };
  }
  if (!existing || !timingSafeEqual(actual, Buffer.from(existing.password, 'hex')))
    throw new HttpError(401, 'Email or password is incorrect.');
  return { id: existing.id, name: existing.name, kind: 'organiser' as const };
}
