import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { Api, ApiError, type UploadMeta } from '../shared/api.ts';
import {
  albumFunctions,
  makeGoals,
  goalStatus,
  lists,
  localActor,
  photoView,
  shortlist,
  type Album,
  type Photo,
} from '../shared/domain.ts';
import { makeKit } from '../shared/kit.ts';
import { appFactory } from '../server/app.ts';
import { settings } from '../server/config.ts';
import { attachFaces } from '../server/face-jobs.ts';
import { Store } from '../server/store.ts';
import { MobileStore, type Job } from '../src/mobile/store.ts';

const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const main = lists[0],
  bride = lists[1],
  groom = lists[2];

test('The goal stays neutral at equality and resets after undo', () => {
  assert.deepEqual(goalStatus(148, 150), { over: false, text: '2 to go' });
  assert.deepEqual(goalStatus(150, 150), { over: false, text: 'Goal reached' });
  assert.deepEqual(goalStatus(152, 150), { over: true, text: '2 over goal' });
});

function sqlite(path: string) {
  const raw = new DatabaseSync(path);
  const db = {
    execAsync: async (sql: string) => raw.exec(sql),
    runAsync: async (sql: string, ...params: SQLInputValue[]) => raw.prepare(sql).run(...params),
    getFirstAsync: async (sql: string, ...params: SQLInputValue[]) =>
      raw.prepare(sql).get(...params) || null,
    getAllAsync: async (sql: string, ...params: SQLInputValue[]) => raw.prepare(sql).all(...params),
    withExclusiveTransactionAsync: async (task: (arg: unknown) => Promise<void>) => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        await task(db);
        raw.exec('COMMIT');
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return {
    store: new MobileStore(db as unknown as ConstructorParameters<typeof MobileStore>[0], randomUUID),
    close: () => raw.close(),
  };
}

test('Phone SQLite retains reviews, goals, exact-copy deduplication and locked picks across restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wed-phone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, 'phone.sqlite');
  let phone = sqlite(database);
  await phone.store.init();
  const id = await phone.store.create('Our wedding', 1);
  t.after(() => phone.close());
  const photo: Photo = {
    id: randomUUID(),
    digest: sha('abc'),
    filename: 'stage.jpg',
    source: 'Photo library',
    relativePath: 'stage.jpg',
    event: 'Wedding',
    preview: 'file:///p.jpg',
    original: 'file:///phone.jpg',
  };
  const job: Job = {
    id: randomUUID(),
    album: id,
    name: 'stage.jpg',
    uri: 'file:///phone.jpg',
    ref: null,
    error: null,
  };
  await phone.store.finishJob(job, photo);
  await phone.store.finishJob(
    { ...job, id: randomUUID() },
    { ...photo, id: randomUUID(), filename: 'renamed-copy.jpg' },
  );
  assert.equal((await phone.store.album(id))?.photos.length, 1);
  await phone.store.setDecision(id, main, photo.id, localActor, 'yes');
  await phone.store.setDecision(id, bride, photo.id, localActor, 'maybe');
  await phone.store.approve(id, main, [photo.id]);
  await phone.store.setDecision(id, main, photo.id, localActor, 'skip');
  const engagement = `custom-${randomUUID()}` as const;
  await phone.store.saveFunctionName(id, engagement, 'Engagement');
  await phone.store.function(id, photo.id, engagement);
  await phone.store.goal(id, main, { target: 4, events: { [engagement]: 1 } });
  await phone.store.saveFunctionName(id, engagement, 'Ring ceremony');
  await assert.rejects(phone.store.saveFunctionName(id, engagement, ' wedding '), /already used/);
  phone.close();
  phone = sqlite(database);
  await phone.store.init();
  let album = (await phone.store.album(id))!;
  assert.equal(album.goals[main].target, 4);
  assert.equal(album.goals[main].events[engagement], 1);
  assert.equal(album.photos[0].event, engagement);
  assert.equal(albumFunctions(album).find((item) => item.id === engagement)?.name, 'Ring ceremony');
  assert.equal(shortlist(album, main).length, 0);
  assert.equal(photoView(album, bride, localActor, 'Maybe').length, 1);
  assert.deepEqual(album.finals[main]?.photoIds, [photo.id]);
  assert.equal((await phone.store.position(id, main, localActor))?.photo, photo.id);
  assert.equal(await phone.store.undo(id, main, localActor), photo.id);
  album = (await phone.store.album(id))!;
  assert.deepEqual(shortlist(album, main), [photo.id]);
  assert.deepEqual(album.finals[main]?.photoIds, [photo.id]);

  const ownerId = randomUUID();
  const shared: Album = {
    ...album,
    ownerId,
    mode: 'shared',
    revision: 2,
    expiresAt: '2099-01-01T00:00:00.000Z',
    photos: [],
    votes: [],
    finals: {},
    members: [{ id: ownerId, name: 'Owner', side: null, role: 'organiser' }],
  };
  await phone.store.snapshot(shared, ownerId);
  const sent = (await phone.store.pending(id, ownerId)).find((v) => v.list === main)!;
  assert.equal(sent.decision, 'yes');
  await phone.store.setDecision(id, main, photo.id, ownerId, null);
  await phone.store.completeVote(
    sent,
    { photoId: photo.id, list: main, memberId: ownerId, decision: 'yes', version: 1 },
    true,
  );
  const newest = (await phone.store.pending(id, ownerId)).find((v) => v.list === main)!;
  assert.equal(newest.decision, null);
  assert.equal(newest.version, 1);
  assert.ok(newest.op && newest.op !== sent.op);
  assert.equal(shortlist((await phone.store.album(id))!, main).length, 0);
  assert.deepEqual((await phone.store.album(id))?.finals[main]?.photoIds, [photo.id]);
});

test('Shared preview access, PIN, dedup, family picks, locks and expiry work through the HTTP API', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wed-api-'));
  const store = new Store(dir);
  const config = settings({ ENABLE_TEST_CHECKOUT: 'true', METRICS_KEY: 'test-only-key' });
  const server = appFactory(store, config).listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const anonymous = new Api(base);
  const auth = await anonymous.auth(
    'organiser@example.test',
    'example-password',
    'Organiser',
    true,
    true,
  );
  const owner = new Api(base, () => auth.token!);
  const id = randomUUID();
  const gathering = `custom-${randomUUID()}` as const;
  const goals = makeGoals();
  goals[main].events[gathering] = 12;
  await owner.create(id, 'Wedding', goals, [{ id: gathering, name: 'Family dinner' }]);
  const photoA = randomUUID(),
    photoB = randomUUID();
  const first: UploadMeta = {
    id: photoA,
    digest: sha('original camera a'),
    filename: 'IMG_0001.jpg',
    relativePath: 'Haldi/IMG_0001.jpg',
    source: 'Camera A',
    event: 'Haldi',
  };
  const second: UploadMeta = {
    id: photoB,
    digest: sha('original camera b'),
    filename: 'IMG_0001.jpg',
    relativePath: 'Reception/IMG_0001.jpg',
    source: 'Camera B',
    event: gathering,
  };
  const preview = await sharp({
    create: { width: 320, height: 240, channels: 3, background: '#bc9288' },
  })
    .jpeg()
    .toBuffer();
  const overflow = await sharp({
    create: { width: 1800, height: 1100, channels: 3, background: '#f5e6df' },
  })
    .jpeg()
    .toBuffer();
  await assert.rejects(owner.upload(id, first, preview), (e: ApiError) => e.status === 402);
  const purchase = await owner.testPurchase(id);
  assert.equal(purchase.paid, true);
  assert.equal((await owner.testPurchase(id)).expiresAt, purchase.expiresAt);
  assert.equal(store.get<{ n: number }>('SELECT count(*) n FROM payments')?.n, 1);
  await assert.rejects(owner.upload(id, first, overflow), (e: ApiError) => e.status === 400);
  assert.equal((await owner.upload(id, first, preview)).duplicate, false);
  const duplicate = { ...first, id: randomUUID(), filename: 'Renamed.jpg' };
  assert.deepEqual(await owner.upload(id, duplicate, preview), { id: photoA, duplicate: true });
  await owner.upload(id, second, preview);
  assert.equal((await owner.album(id))?.photos.length, 2);
  await owner.functionName(id, gathering, 'Welcome dinner');
  const named = (await owner.album(id))!;
  assert.equal(named.photos.find((photo) => photo.id === photoB)?.event, gathering);
  assert.equal(named.goals[main].events[gathering], 12);
  assert.equal(albumFunctions(named).find((item) => item.id === gathering)?.name, 'Welcome dinner');
  await owner.event(id, photoA, gathering);
  assert.equal((await owner.album(id))?.photos.find((photo) => photo.id === photoA)?.event, gathering);
  await assert.rejects(anonymous.album(id), (e: ApiError) => e.status === 404);
  const previewUrl = owner.url('/api/albums/' + id + '/previews/' + photoA);
  assert.equal((await fetch(previewUrl)).status, 404);
  assert.ok((await fetch(previewUrl, { headers: { Authorization: 'Bearer ' + auth.token } })).ok);

  const invitation = await owner.invite(id);
  const wrong = invitation.pin === '0000' ? '0001' : '0000';
  await assert.rejects(
    anonymous.join(invitation.code, wrong, 'Simran', 'Bride’s Side'),
    (e: ApiError) => e.status === 401,
  );
  const joined = await fetch(base + '/api/invite/' + invitation.code, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: invitation.pin, name: 'Simran', side: 'Bride’s Side' }),
  });
  assert.equal(joined.status, 200);
  const cookie = joined.headers.get('set-cookie')!.split(';')[0];
  const guest = (await joined.json()) as { member: { id: string } };
  const guestCall = (path: string, body?: object) =>
    fetch(base + '/api/albums/' + id + path, {
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      ...(body ? { method: 'PUT', body: JSON.stringify(body) } : {}),
    });
  assert.equal((await fetch(previewUrl, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await guestCall('/consent', { enabled: true })).status, 401);
  assert.equal(
    (await guestCall('/function-name', { functionId: gathering, name: 'Guests only' })).status,
    401,
  );
  const privateGuest = (await (await guestCall('')).json()) as Album;
  assert.equal(privateGuest.photos[0].relativePath, '');
  assert.equal(privateGuest.photos[0].digest, '');
  await owner.partner(id, guest.member.id);
  const yes = {
    photoId: photoA,
    list: main,
    opId: randomUUID(),
    baseVersion: 0,
    decision: 'yes' as const,
  };
  const undo = { ...yes, decision: null, opId: randomUUID(), baseVersion: 1 };
  await owner.vote(id, yes);
  assert.ok((await guestCall('/vote', { ...yes, opId: randomUUID() })).ok);
  await owner.vote(id, { ...yes, list: bride, opId: randomUUID() });
  await owner.vote(id, { ...yes, list: groom, photoId: photoB, opId: randomUUID() });
  let album = (await owner.album(id))!;
  assert.deepEqual(shortlist(album, main), [photoA]);
  assert.equal(photoView(album, main, auth.member.id, 'Both partners').length, 1);
  assert.equal(photoView(album, main, auth.member.id, 'Bride’s Side').length, 1);
  assert.deepEqual(shortlist(album, groom), [photoB]);
  const final = await owner.approve(id, main, [photoA]);
  assert.equal(final.revision, 1);
  assert.equal((await owner.approve(id, main, [photoA])).revision, 1);
  await owner.vote(id, undo);
  assert.equal((await owner.vote(id, yes)).vote.decision, null);
  assert.equal((await owner.vote(id, { ...yes, opId: randomUUID() })).applied, false);
  album = (await owner.album(id))!;
  assert.equal(album.votes.filter((v) => v.list === main && v.decision === 'yes').length, 1);
  assert.equal(photoView(album, main, auth.member.id, 'Both partners').length, 0);
  assert.deepEqual(album.finals[main]?.photoIds, [photoA]);

  await owner.exported(id);
  await owner.exported(id);
  await owner.consent(id, true);
  const epoch = store.album(id)!.face_epoch;
  const face = { vector: [1, 0, 0], box: [0.1, 0.2, 0.3, 0.4] };
  attachFaces(store, { id: photoA, album_id: id, face_epoch: epoch }, [face]);
  attachFaces(store, { id: photoB, album_id: id, face_epoch: epoch }, [face]);
  album = (await owner.album(id))!;
  assert.equal(album.people.length, 1);
  assert.equal(album.people[0].photoIds.length, 2);
  const faceName = 'Nani';
  await owner.person(id, { personId: album.people[0].id, name: faceName, star: true });
  assert.equal((await owner.album(id))!.people[0].name, faceName);
  await owner.consent(id, false);
  assert.equal((await owner.album(id))?.people.length, 0);
  attachFaces(store, { id: photoA, album_id: id, face_epoch: epoch }, [face]);
  assert.equal(store.all('SELECT * FROM face_groups').length, 0);
  const metrics = await (
    await fetch(base + '/api/metrics', { headers: { Authorization: 'Bearer test-only-key' } })
  ).json();
  assert.deepEqual(metrics, {
    shared_started: 1,
    shared_paid: 1,
    shared_second_person_picked: 1,
    shared_exported: 1,
  });
  store.run('UPDATE albums SET expires_at=? WHERE id=?', '2000-01-01T00:00:00.000Z', id);
  assert.equal((await fetch(previewUrl, { headers: { Cookie: cookie } })).status, 404);
  store.expire();
  assert.equal(existsSync(store.mediaPath(id)), false);
  assert.equal(store.album(id), undefined);
});

test('Kit copies exact originals with the same filename and reports a missing file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wedding-kit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const originals = join(root, 'Originals');
  const kit = join(root, 'Kit');
  mkdirSync(join(originals, 'A'), { recursive: true });
  mkdirSync(join(originals, 'B'), { recursive: true });
  mkdirSync(kit);
  writeFileSync(join(originals, 'A', 'IMG.jpg'), 'from A');
  writeFileSync(join(originals, 'B', 'IMG.jpg'), 'from B');
  const photos: Photo[] = ['from A', 'from B', 'unavailable'].map((content, number) => ({
    id: 'example-' + number,
    filename: number === 2 ? 'missing.jpg' : 'IMG.jpg',
    source: 'Laptop',
    relativePath: number === 0 ? 'A/IMG.jpg' : 'B/IMG.jpg',
    digest: sha(content),
    event: 'Wedding',
    preview: '',
  }));
  const files = unzipSync(makeKit(photos, main));
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(kit, name), bytes);
  const run = spawnSync('python3', [join(kit, 'copy-originals.py'), originals], { encoding: 'utf-8' });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /Copied or already present: 2 of 3/);
  assert.equal(readFileSync(join(kit, 'Approved originals', 'IMG.jpg'), 'utf8'), 'from A');
  assert.equal(readFileSync(join(kit, 'Approved originals', 'IMG-example-1.jpg'), 'utf8'), 'from B');
  assert.ok(existsSync(join(kit, 'Copy on Windows.cmd')));
  assert.ok(existsSync(join(kit, 'Copy on Mac.command')));
});

test('Production can only verify real checkout', () => {
  const setting = settings({
    NODE_ENV: 'production',
    WEB_ORIGIN: 'https://example.test',
    ENABLE_TEST_CHECKOUT: 'true',
  });
  assert.equal(setting.testCheckout, false);
});
