import type { Express, Request } from 'express';
import { createReadStream, statSync } from 'node:fs';
import sharp from 'sharp';
import { actor } from './auth.ts';
import { idPattern, textField, weddingId } from './app.ts';
import { HttpError } from './payments.ts';
import { now, randomToken, type AlbumRow, type Store } from './store.ts';
import {
  albumFunctions,
  choices,
  lists,
  withFunctionName,
  type Album,
  type AlbumList,
  type Goal,
  type FunctionName,
  type VoteEdit,
  type WeddingFunction,
} from '../shared/domain.ts';

export function albumRoutes(
  app: Express,
  store: Store,
  ownerAccess: (req: Request, paidRequired?: boolean) => AlbumRow,
  origin: string,
) {
  function access(req: Request) {
    const id = weddingId(String(req.params.id));
    const member = actor(store, req, id);
    const row = store.album(id);
    if (!member || !row || row.cleanup_at || !row.expires_at || row.expires_at <= now()) {
      throw new HttpError(404, 'This album is unavailable. Check your invitation or sign-in.');
    }
    return { row, member };
  }

  const requirePhoto = (album: string, id: unknown) => {
    if (typeof id !== 'string' || !idPattern.test(id))
      throw new HttpError(400, 'Choose a photo from this wedding.');
    const row = store.get<{ id: string; payload: string }>(
      'SELECT id,payload FROM photos WHERE id=? AND album_id=?',
      id,
      album,
    );
    if (!row) throw new HttpError(404, 'This photo is still being uploaded or is unavailable.');
    return row;
  };
  function albumList(value: unknown): AlbumList {
    if (typeof value === 'string' && lists.includes(value as AlbumList)) return value as AlbumList;
    throw new HttpError(400, 'Choose an album list.');
  }

  app.get('/api/albums/:id', (req, res) => {
    const { row, member } = access(req);
    res.json(Number(req.query.after) === row.revision ? null : store.snapshot(row, member));
  });

  app.get('/api/albums/:id/events', (req, res) => {
    const { row } = access(req);
    res.set({
      'Content-Type': 'text/event-stream',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.flushHeaders();
    let heartbeat: ReturnType<typeof setInterval>;
    const send = () => {
      try {
        access(req);
        res.write('data: changed\n\n');
      } catch {
        res.write('event: closed\ndata: Album access ended\n\n');
        res.end();
      }
    };
    const stop = store.listen(row.id, send);
    res.on('close', () => {
      stop();
      clearInterval(heartbeat);
    });
    heartbeat = setInterval(send, 20_000);
    send();
  });

  app.get('/api/albums/:id/previews/:photoId', (req, res) => {
    const { row } = access(req);
    const { id } = requirePhoto(row.id, req.params.photoId);
    const path = store.mediaPath(row.id, id);
    let bytes: number;
    try {
      bytes = statSync(path).size;
    } catch {
      throw new HttpError(404, 'This preview is unavailable.');
    }
    res.set({ 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes) });
    const stream = createReadStream(path);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });

  app.get('/api/albums/:id/faces/:person', async (req, res) => {
    const { row } = access(req);
    if (!row.face_consent) throw new HttpError(404, 'Face grouping is disabled.');
    const link = store.get<{ photo: string; box: string }>(
      'SELECT photo,box FROM face_links WHERE person=? AND album_id=? ORDER BY rowid LIMIT 1',
      req.params.person,
      row.id,
    );
    if (!link) throw new HttpError(404, 'This face preview is unavailable.');
    const image = sharp(store.mediaPath(row.id, link.photo));
    const { width, height } = await image.metadata();
    if (!width || !height) throw new HttpError(404, 'This face preview is unavailable.');
    const [x, y, w, h] = JSON.parse(link.box) as number[];
    const left = Math.max(0, Math.floor((x - w * 0.15) * width));
    const top = Math.max(0, Math.floor((y - h * 0.15) * height));
    const right = Math.min(width, Math.ceil((x + w * 1.15) * width));
    const bottom = Math.min(height, Math.ceil((y + h * 1.15) * height));
    const bytes = await image
      .extract({ left, top, width: right - left, height: bottom - top })
      .resize(160, 160)
      .jpeg()
      .toBuffer();
    if (!store.album(row.id)?.face_consent) throw new HttpError(404, 'Face grouping is disabled.');
    res.type('jpeg').send(bytes);
  });

  app.put('/api/albums/:id/vote', (req, res) => {
    const { row, member } = access(req);
    const data = (req.body || {}) as VoteEdit;
    const list = albumList(data.list);
    const photo = requirePhoto(row.id, data.photoId);
    if (
      typeof data.opId !== 'string' ||
      !idPattern.test(data.opId) ||
      !Number.isSafeInteger(data.baseVersion) ||
      data.baseVersion < 0 ||
      (data.decision !== null && !choices.includes(data.decision))
    )
      throw new HttpError(400, 'This pick could not be read.');
    const result = store.tx(() => {
      const already = store.get<{ actor: string; album_id: string }>(
        'SELECT actor,album_id FROM vote_ops WHERE op_id=?',
        data.opId,
      );
      const before = store.readVote(row.id, list, photo.id, member.id);
      if (already) {
        if (already.actor !== member.id || already.album_id !== row.id)
          throw new HttpError(409, 'This pick belongs to another session.');
        return { vote: before, applied: before.decision === data.decision, changed: false };
      }
      store.run('INSERT INTO vote_ops VALUES(?,?,?)', data.opId, row.id, member.id);
      if (before.version !== data.baseVersion) return { vote: before, applied: false, changed: false };
      const version = before.version + 1;
      store.run(
        `INSERT INTO votes VALUES(?,?,?,?,?,?) ON CONFLICT(album_id,list,photo_id,actor)
        DO UPDATE SET decision=excluded.decision,version=excluded.version`,
        row.id,
        list,
        photo.id,
        member.id,
        data.decision,
        version,
      );
      if (!row.collaborated && member.kind === 'guest' && data.decision === 'yes') {
        store.run('UPDATE albums SET collaborated=1 WHERE id=?', row.id);
        store.metric('shared_second_person_picked');
      }
      return { vote: { ...before, decision: data.decision, version }, applied: true, changed: true };
    });
    if (result.changed) store.changed(row.id);
    res.json({ vote: result.vote, applied: result.applied });
  });

  app.put('/api/albums/:id/goal', (req, res) => {
    const row = ownerAccess(req, true);
    const list = albumList(req.body?.list);
    const goal = req.body?.goal as Goal;
    if (!goal || !Number.isInteger(goal.target) || goal.target < 1 || goal.target > 100_000)
      throw new HttpError(400, 'Enter a positive album goal.');
    const events: Goal['events'] = {};
    const names = albumFunctions({ functionNames: JSON.parse(row.function_names) });
    for (const { id: event } of names) {
      const target = goal.events?.[event];
      if (target === undefined) continue;
      if (!Number.isInteger(target) || target < 1 || target > 100_000)
        throw new HttpError(400, 'Enter a positive function goal.');
      events[event] = target;
    }
    const goals = JSON.parse(row.goals) as Album['goals'];
    goals[list] = { target: goal.target, events };
    store.run('UPDATE albums SET goals=? WHERE id=?', JSON.stringify(goals), row.id);
    store.changed(row.id);
    res.json({});
  });

  app.put('/api/albums/:id/event', (req, res) => {
    const row = ownerAccess(req, true);
    const photo = requirePhoto(row.id, req.body?.photoId);
    const event = req.body?.event as WeddingFunction;
    if (!albumFunctions({ functionNames: JSON.parse(row.function_names) }).some(({ id }) => id === event))
      throw new HttpError(400, 'Choose a wedding function.');
    store.run(
      'UPDATE photos SET payload=? WHERE id=?',
      JSON.stringify({ ...JSON.parse(photo.payload), event }),
      photo.id,
    );
    store.changed(row.id);
    res.json({});
  });

  app.put('/api/albums/:id/function-name', (req, res) => {
    const row = ownerAccess(req, true);
    const current = { functionNames: JSON.parse(row.function_names) };
    let functionNames: FunctionName[];
    try {
      functionNames = withFunctionName(current, req.body?.functionId, req.body?.name);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    store.run('UPDATE albums SET function_names=? WHERE id=?', JSON.stringify(functionNames), row.id);
    store.changed(row.id);
    res.json({});
  });

  app.put('/api/albums/:id/partner', (req, res) => {
    const row = ownerAccess(req, true);
    const id = req.body?.memberId ?? null;
    if (
      id !== null &&
      (typeof id !== 'string' ||
        !store.get('SELECT id FROM guests WHERE id=? AND album_id=?', id, row.id))
    ) {
      throw new HttpError(400, 'Choose someone who joined this wedding.');
    }
    store.run('UPDATE albums SET partner_id=? WHERE id=?', id, row.id);
    store.changed(row.id);
    res.json({});
  });

  app.put('/api/albums/:id/consent', (req, res) => {
    const row = ownerAccess(req, true);
    if (typeof req.body?.enabled !== 'boolean')
      throw new HttpError(400, 'Choose whether to enable face grouping.');
    const enable = req.body.enabled;
    if (enable === !!row.face_consent) return res.json({});
    store.tx(() => {
      store.run(
        'UPDATE albums SET face_consent=?,face_epoch=face_epoch+1 WHERE id=?',
        Number(enable),
        row.id,
      );
      if (!enable) {
        store.run('DELETE FROM face_groups WHERE album_id=?', row.id);
        store.run("UPDATE photos SET face_state='pending' WHERE album_id=?", row.id);
      }
    });
    if (!enable) store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    store.changed(row.id);
    res.json({});
  });

  app.put('/api/albums/:id/person', (req, res) => {
    const { row, member } = access(req);
    const { personId, name, star, mergeInto, removePhoto } = req.body || {};
    if (
      typeof personId !== 'string' ||
      !store.get('SELECT id FROM face_groups WHERE id=? AND album_id=?', personId, row.id)
    ) {
      throw new HttpError(404, 'This face group is unavailable.');
    }
    if (
      (name !== undefined || mergeInto !== undefined || removePhoto !== undefined) &&
      member.id !== row.owner
    ) {
      throw new HttpError(403, 'Only the organiser can edit shared names and groups.');
    }
    store.tx(() => {
      if (name !== undefined) {
        const value = name === '' ? null : textField(name, 'name', 60);
        store.run('UPDATE face_groups SET name=? WHERE id=?', value, personId);
      }
      if (typeof star === 'boolean') {
        if (star) store.run('INSERT OR IGNORE INTO stars VALUES(?,?)', personId, member.id);
        else store.run('DELETE FROM stars WHERE person=? AND actor=?', personId, member.id);
      }
      if (mergeInto !== undefined) {
        if (
          personId === mergeInto ||
          typeof mergeInto !== 'string' ||
          !store.get('SELECT id FROM face_groups WHERE id=? AND album_id=?', mergeInto, row.id)
        ) {
          throw new HttpError(400, 'Choose a different person in this wedding.');
        }
        store.run(
          'INSERT OR IGNORE INTO face_links SELECT album_id,?,photo,box FROM face_links WHERE person=?',
          mergeInto,
          personId,
        );
        store.run(
          'INSERT OR IGNORE INTO stars SELECT ?,actor FROM stars WHERE person=?',
          mergeInto,
          personId,
        );
        store.run('DELETE FROM face_groups WHERE id=?', personId);
      }
      if (removePhoto !== undefined) {
        const photo = requirePhoto(row.id, removePhoto);
        store.run('DELETE FROM face_links WHERE person=? AND photo=?', personId, photo.id);
        store.run('INSERT OR IGNORE INTO face_exclusions VALUES(?,?,?)', row.id, personId, photo.id);
      }
    });
    store.changed(row.id);
    res.json({});
  });

  app.post('/api/albums/:id/approve', (req, res) => {
    const row = ownerAccess(req, true);
    const list = albumList(req.body?.list);
    const ids = req.body?.photoIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > row.photo_limit)
      throw new HttpError(400, 'Choose at least one photo to approve.');
    const unique = [...new Set(ids as unknown[])].map((id) => requirePhoto(row.id, id).id);
    const result = store.tx(() => {
      const last = store.get<{ revision: number; photo_ids: string; approved_at: string }>(
        'SELECT revision,photo_ids,approved_at FROM finals WHERE album_id=? AND list=? ORDER BY revision DESC LIMIT 1',
        row.id,
        list,
      );
      const serialized = JSON.stringify(unique);
      if (last?.photo_ids === serialized)
        return { revision: last.revision, photoIds: unique, approvedAt: last.approved_at };
      const revision = (last?.revision ?? 0) + 1;
      const approvedAt = now();
      store.run('INSERT INTO finals VALUES(?,?,?,?,?)', row.id, list, revision, serialized, approvedAt);
      return { revision, photoIds: unique, approvedAt };
    });
    store.changed(row.id);
    res.json(result);
  });

  app.post('/api/albums/:id/exported', (req, res) => {
    const row = ownerAccess(req, true);
    if (!store.get('SELECT revision FROM finals WHERE album_id=? LIMIT 1', row.id))
      throw new HttpError(409, 'Approve a selection first.');
    const token = store.tx(() => {
      if (!row.exported) {
        store.run('UPDATE albums SET exported=1 WHERE id=?', row.id);
        store.metric('shared_exported');
      }
      store.run('INSERT OR IGNORE INTO handoffs VALUES(?,?)', randomToken(), row.id);
      return store.get<{ token: string }>('SELECT token FROM handoffs WHERE album_id=?', row.id)!.token;
    });
    res.json({ inquiry: origin + '/photographer/' + token });
  });
}
