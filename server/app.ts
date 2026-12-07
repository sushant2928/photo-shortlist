import express, { type Request } from 'express';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import sharp from 'sharp';
import { albumRoutes } from './album-routes.ts';
import { actor, credentials, organiser, sessionCookie } from './auth.ts';
import type { AppConfig } from './config.ts';
import { confirmPayment, HttpError, startCheckout, testPayment } from './payments.ts';
import { now, randomToken, sha, type Store } from './store.ts';
import {
  albumFunctions,
  makeGoals,
  parseFunctionName,
  sides,
  type FunctionName,
  type Side,
} from '../shared/domain.ts';
import type { UploadMeta } from '../shared/api.ts';

export const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const digestPattern = /^[0-9a-f]{64}$/;
const invitePattern = /^[\w-]{43}$/;

export function textField(input: unknown, label: string, max = 200) {
  if (typeof input !== 'string' || !input.trim() || input.length > max || /[\x00-\x1f\x7f]/.test(input)) {
    throw new HttpError(400, 'Enter a valid ' + label + '.');
  }
  return input.trim();
}

export function weddingId(value: string) {
  if (!idPattern.test(value)) throw new HttpError(404, 'This wedding is unavailable.');
  return value;
}

function readFunctionNames(input: unknown): FunctionName[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new HttpError(400, 'Provide a list of wedding functions.');
  try {
    const functionNames = input.map((item) => parseFunctionName(item?.id, item?.name));
    const all = albumFunctions({ functionNames });
    if (
      new Set(functionNames.map(({ id }) => id)).size !== functionNames.length ||
      new Set(all.map(({ name }) => name.toLowerCase())).size !== all.length
    )
      throw new Error('Use a different name for each wedding function.');
    return functionNames;
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}

export function appFactory(store: Store, config: AppConfig) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    if (req.path.startsWith('/api/')) {
      res.set('Cache-Control', 'no-store');
      const origin = req.get('origin');
      if (
        origin &&
        origin !== config.origin &&
        !(!config.production && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
      ) {
        next(new HttpError(403, 'This request came from another website.'));
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '900kb' }));

  const attempts = new Map<string, { total: number; until: number }>();
  function rate(req: Request, key: string, limit: number, useIp = true, consume = true) {
    const now = Date.now();
    const id = (useIp ? (req.ip || '') + ':' : '') + key;
    if (attempts.size > 4096) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const entry = attempts.get(id);
    const streak = entry && entry.until > now ? entry : { total: 0, until: now + 15 * 60_000 };
    if (streak.total >= limit)
      throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
    if (consume) {
      streak.total++;
      attempts.set(id, streak);
    }
  }

  app.get('/api/offer', (_req, res) =>
    res.json({
      photoLimit: config.photoLimit,
      months: config.months,
      testCheckout: config.testCheckout,
      india: !!(config.razorKey && config.razorSecret),
      global: !!config.stripeKey,
      driveClientId: config.driveClientId,
      driveApiKey: config.driveApiKey,
    }),
  );

  app.post('/api/auth/:verb', async (req, res) => {
    if (req.params.verb === 'logout') {
      const member = actor(store, req);
      if (member) store.run('DELETE FROM sessions WHERE hash=?', member.tokenHash);
      res.clearCookie('wedding_session', { path: '/', secure: config.secureCookies });
      return res.json({});
    }
    if (req.params.verb !== 'create' && req.params.verb !== 'login')
      throw new HttpError(404, 'Unknown sign-in action.');
    rate(req, 'sign-in', 15);
    const member = await credentials(store, req.body || {}, req.params.verb === 'create');
    const token = sessionCookie(store, config, res, member);
    return res.json({ member, ...(req.body?.device === true ? { token } : {}) });
  });

  app.get('/api/me', (req, res) => {
    const member = actor(store, req, typeof req.query.album === 'string' ? req.query.album : undefined);
    if (!member) throw new HttpError(401, 'Sign in or re-open your invitation.');
    const { tokenHash: _secret, ...session } = member;
    res.json(session);
  });

  app.get('/api/albums', (req, res) => {
    const member = organiser(store, req);
    res.json(
      store
        .all<NonNullable<ReturnType<Store['album']>>>(
          'SELECT * FROM albums WHERE owner=? AND cleanup_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY rowid DESC',
          member.id,
          now(),
        )
        .map((album) => store.summary(album)),
    );
  });

  app.post('/api/albums', (req, res) => {
    const member = organiser(store, req);
    const id = weddingId(String(req.body?.id || ''));
    const title = textField(req.body?.title, 'wedding name', 80);
    const existing = store.album(id);
    if (existing && existing.owner !== member.id)
      throw new HttpError(404, 'This wedding is unavailable.');
    if (existing) return res.json(store.summary(existing));
    const functionNames = readFunctionNames(req.body?.functionNames);
    const goals = makeGoals();
    if (req.body?.goals) {
      for (const list of Object.keys(goals) as (keyof typeof goals)[]) {
        const value = req.body.goals[list];
        if (value && Number.isInteger(value.target) && value.target > 0 && value.target <= 100_000)
          goals[list].target = value.target;
        for (const { id: event } of albumFunctions({ functionNames })) {
          const target = value?.events?.[event];
          if (Number.isInteger(target) && target > 0 && target <= 100_000)
            goals[list].events[event] = target;
        }
      }
    }
    return res.json(
      store.summary(store.makeAlbum(id, member.id, title, config.photoLimit, goals, functionNames)),
    );
  });

  app.post('/api/invite/:code', (req, res) => {
    const { code } = req.params;
    if (!invitePattern.test(code)) throw new HttpError(404, 'This invitation is unavailable.');
    const codeHash = sha(code);
    const invitation = store.get<{ album_id: string; salt: string; pin_hash: string; created: string }>(
      'SELECT * FROM invites WHERE hash=?',
      codeHash,
    );
    const row = invitation && store.album(invitation.album_id);
    if (
      !invitation ||
      !row ||
      row.cleanup_at ||
      !row.expires_at ||
      row.expires_at <= now() ||
      invitation.created < new Date(Date.now() - 30 * 86_400_000).toISOString()
    ) {
      throw new HttpError(404, 'This invitation has expired. Ask the organiser for a new link.');
    }
    const pin = String(req.body?.pin || '');
    rate(req, 'join', 25, true, false);
    rate(req, 'invitation-' + codeHash, 45, false, false);
    if (!/^\d{4}$/.test(pin) || sha(invitation.salt + ':' + pin) !== invitation.pin_hash) {
      rate(req, 'join', 25);
      rate(req, 'invitation-' + codeHash, 45, false);
      throw new HttpError(401, 'The PIN is incorrect.');
    }
    const current = actor(store, req, row.id);
    if (current) {
      const { tokenHash: _secret, ...member } = current;
      return res.json({ member, album: row.id });
    }
    const name = textField(req.body?.name, 'name', 60);
    const side = req.body?.side as Side;
    if (!sides.includes(side)) throw new HttpError(400, 'Choose your side of the family.');
    const member = { id: crypto.randomUUID(), name, kind: 'guest' as const, albumId: row.id };
    store.run('INSERT INTO guests VALUES(?,?,?,?)', member.id, row.id, name, side);
    sessionCookie(store, config, res, member);
    store.changed(row.id);
    return res.json({ member, album: row.id });
  });

  const ownerAccess = (req: Request, paidRequired = false) => {
    const id = weddingId(String(req.params.id));
    const member = organiser(store, req);
    const album = store.album(id);
    if (
      !album ||
      album.cleanup_at ||
      album.owner !== member.id ||
      (album.expires_at && album.expires_at <= now())
    ) {
      throw new HttpError(404, 'This wedding is unavailable.');
    }
    if (paidRequired && !album.paid_at) throw new HttpError(402, 'Activate shared access first.');
    return album;
  };

  app.post('/api/albums/:id/checkout', async (req, res) => {
    rate(req, 'checkout', 20);
    res.json(await startCheckout(store, config, ownerAccess(req), req.body?.market));
  });
  app.post('/api/albums/:id/payment', async (req, res) => {
    rate(req, 'confirm-payment', 30);
    res.json(await confirmPayment(store, config, ownerAccess(req), req.body || {}));
  });
  app.post('/api/albums/:id/test-payment', (req, res) =>
    res.json(testPayment(store, config, ownerAccess(req))),
  );
  app.delete('/api/albums/:id', (req, res) => {
    store.deleteAlbum(ownerAccess(req).id);
    res.json({});
  });

  app.post('/api/albums/:id/invite', (req, res) => {
    const album = ownerAccess(req, true);
    const code = randomToken();
    const pin = String(randomInt(10000)).padStart(4, '0');
    const salt = randomToken();
    store.tx(() => {
      store.run('DELETE FROM invites WHERE album_id=?', album.id);
      store.run(
        'INSERT INTO invites VALUES(?,?,?,?,?)',
        sha(code),
        album.id,
        salt,
        sha(salt + ':' + pin),
        now(),
      );
    });
    res.json({ code, pin });
  });

  app.put(
    '/api/albums/:id/previews/:photoId',
    express.raw({ type: 'image/jpeg', limit: '350kb' }),
    async (req, res) => {
      const album = ownerAccess(req, true);
      const photoId = String(req.params.photoId);
      if (!idPattern.test(photoId) || !Buffer.isBuffer(req.body))
        throw new HttpError(400, 'Provide a JPEG preview and a photo ID.');
      let info: UploadMeta;
      try {
        info = JSON.parse(decodeURIComponent(req.get('x-photo') || ''));
      } catch {
        throw new HttpError(400, 'The preview metadata is invalid.');
      }
      if (
        !info ||
        info.id !== photoId ||
        !digestPattern.test(info.digest) ||
        !albumFunctions({ functionNames: JSON.parse(album.function_names) }).some(
          ({ id }) => id === info.event,
        )
      ) {
        throw new HttpError(400, 'The preview metadata is incomplete.');
      }
      const payload: UploadMeta = {
        id: photoId,
        digest: info.digest,
        event: info.event,
        filename: textField(info.filename, 'filename', 255),
        source: textField(info.source, 'source', 140),
        relativePath: textField(info.relativePath, 'path', 1500),
        ...(info.sourceRef ? { sourceRef: textField(info.sourceRef, 'source reference', 200) } : {}),
      };
      const known = store.get<{ id: string }>(
        'SELECT id FROM photos WHERE album_id=? AND digest=?',
        album.id,
        payload.digest,
      );
      if (known) return res.json({ id: known.id, duplicate: true });
      let preview: Buffer;
      try {
        const image = sharp(req.body, { limitInputPixels: 2_600_000 });
        const meta = await image.metadata();
        if (
          meta.format !== 'jpeg' ||
          !meta.width ||
          !meta.height ||
          Math.max(meta.width, meta.height) > 1600
        )
          throw new Error();
        preview = await image.autoOrient().jpeg({ quality: 75, mozjpeg: true }).toBuffer();
        if (preview.length > 358400)
          preview = await sharp(preview)
            .resize({ width: 1000, height: 1000, fit: 'inside' })
            .jpeg({ quality: 63 })
            .toBuffer();
        if (preview.length > 358400) throw new Error();
      } catch {
        throw new HttpError(400, 'Compress this photo to a JPEG preview and try again.');
      }
      const result = store.tx(() => {
        const current = ownerAccess(req, true);
        const existing = store.get<{ id: string }>(
          'SELECT id FROM photos WHERE album_id=? AND digest=?',
          album.id,
          payload.digest,
        );
        if (existing) return { id: existing.id, duplicate: true };
        if (store.summary(current).photos >= current.photo_limit)
          throw new HttpError(409, 'This wedding has reached its paid photo limit.');
        if (store.get('SELECT id FROM photos WHERE id=?', photoId))
          throw new HttpError(409, 'This photo ID belongs to another file.');
        const path = store.mediaPath(album.id, photoId);
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const temp = path + '.' + randomToken() + '.part';
        try {
          writeFileSync(temp, preview, { mode: 0o600 });
          renameSync(temp, path);
          store.run(
            'INSERT INTO photos(id,album_id,digest,payload) VALUES(?,?,?,?)',
            photoId,
            album.id,
            payload.digest,
            JSON.stringify(payload),
          );
        } catch (error) {
          if (existsSync(temp)) unlinkSync(temp);
          if (existsSync(path)) unlinkSync(path);
          throw error;
        }
        return { id: photoId, duplicate: false };
      });
      if (!result.duplicate) store.changed(album.id);
      return res.json(result);
    },
  );

  albumRoutes(app, store, ownerAccess, config.origin);

  app.post('/api/photographer/:code', (req, res) => {
    rate(req, 'photographer-inquiry', 8);
    if (!invitePattern.test(req.params.code))
      throw new HttpError(404, 'This handoff link is unavailable.');
    const entry = store.get<{ album_id: string }>(
      'SELECT h.album_id FROM handoffs h JOIN albums a ON a.id=h.album_id WHERE h.token=? AND a.cleanup_at IS NULL AND a.expires_at>?',
      req.params.code,
      now(),
    );
    if (!entry) throw new HttpError(404, 'This handoff link is unavailable.');
    const email = textField(req.body?.email, 'email', 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email.');
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 1000) : '';
    store.tx(() => {
      const result = store.run(
        'INSERT OR IGNORE INTO inquiries VALUES(?,?,?,?)',
        entry.album_id,
        email,
        message,
        now(),
      );
      if (result.changes) store.metric('photographer_inquiries');
    });
    res.json({});
  });

  app.get('/api/metrics', (req, res) => {
    if (!config.metricsKey || req.get('authorization') !== 'Bearer ' + config.metricsKey)
      throw new HttpError(404, 'Unavailable.');
    res.json(
      Object.fromEntries(
        store.all<{ key: string; value: number }>('SELECT * FROM metrics').map((m) => [m.key, m.value]),
      ),
    );
  });
  app.get('/api/inquiries', (req, res) => {
    if (!config.metricsKey || req.get('authorization') !== 'Bearer ' + config.metricsKey)
      throw new HttpError(404, 'Unavailable.');
    res.json(store.all('SELECT email,message,created FROM inquiries ORDER BY created DESC LIMIT 500'));
  });

  const webRoot = resolve('web/dist');
  app.use(express.static(webRoot, { index: false }));
  app.use((req, res, next) => {
    if (
      req.method !== 'GET' ||
      req.path.startsWith('/api/') ||
      !existsSync(resolve(webRoot, 'index.html'))
    )
      return next();
    return res.sendFile(resolve(webRoot, 'index.html'));
  });
  app.use((_req, res) => res.status(404).json({ error: 'This page is unavailable.' }));
  app.use((error: unknown, _req: Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    const status = typeof error === 'object' && error && 'status' in error ? Number(error.status) : 500;
    if (status >= 500 || status < 400)
      console.error(error instanceof Error ? error.message : 'Unhandled request error.');
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error:
        status === 413
          ? 'This upload is too large.'
          : status < 500
            ? 'This request could not be read.'
            : 'The service could not complete this request.',
    });
  });
  return app;
}
