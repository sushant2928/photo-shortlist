import * as onnx from 'onnxruntime-node';
import sharp from 'sharp';
import { alignedInput, boxes, detectorInput, normalized } from '../src/media/geometry.ts';
import { prepareFaceModels } from './models.ts';
import { now, type Store } from './store.ts';

type Face = { vector: number[]; box: number[] };
type PhotoJob = { id: string; album_id: string; face_epoch: number };

let modelSessions: Promise<onnx.InferenceSession[]> | undefined;

function faceSessions() {
  modelSessions ??= prepareFaceModels()
    .then((paths) =>
      Promise.all(
        paths.map((path) =>
          onnx.InferenceSession.create(path, {
            executionProviders: ['cpu'],
            intraOpNumThreads: 2,
            logSeverityLevel: 3,
          }),
        ),
      ),
    )
    .catch((error) => {
      modelSessions = undefined;
      throw error;
    });
  return modelSessions;
}

export async function readFaces(inputFile: string): Promise<Face[]> {
  const [detector, recognizer] = await faceSessions();
  const { data, info } = await sharp(inputFile)
    .ensureAlpha()
    .resize({
      width: 1200,
      height: 1200,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const image = { data, width: info.width, height: info.height };
  const input = await detectorInput(image);
  const detected = await detector.run({
    [detector.inputNames[0]]: new onnx.Tensor('float32', input.tensor, [1, 3, 640, 640]),
  });
  const fields = Object.fromEntries(
    Object.entries(detected).map(([name, tensor]) => [name, { data: tensor.data as Float32Array }]),
  );
  const result: Face[] = [];
  for (const face of boxes(fields, input.scale, image.width, image.height).slice(0, 55)) {
    const encoded = await recognizer.run({
      [recognizer.inputNames[0]]: new onnx.Tensor(
        'float32',
        alignedInput(image, face.points),
        [1, 3, 112, 112],
      ),
    });
    const left = Math.max(0, face.x);
    const top = Math.max(0, face.y);
    const right = Math.min(image.width, face.x + face.w);
    const bottom = Math.min(image.height, face.y + face.h);
    result.push({
      vector: normalized(encoded[recognizer.outputNames[0]].data as Float32Array),
      box: [
        left / image.width,
        top / image.height,
        (right - left) / image.width,
        (bottom - top) / image.height,
      ],
    });
  }
  return result;
}

export function attachFaces(store: Store, job: PhotoJob, faces: Face[]) {
  const applied = store.tx(() => {
    const album = store.album(job.album_id);
    if (
      !album?.face_consent ||
      album.face_epoch !== job.face_epoch ||
      album.cleanup_at ||
      !album.expires_at ||
      album.expires_at <= now() ||
      !store.get("SELECT id FROM photos WHERE id=? AND face_state='pending'", job.id)
    )
      return false;
    const groups = store
      .all<{ id: string; embedding: string }>(
        'SELECT id,embedding FROM face_groups WHERE album_id=? AND embedding IS NOT NULL',
        job.album_id,
      )
      .map((group) => ({ id: group.id, vector: JSON.parse(group.embedding) as number[] }));
    const used = new Set<string>();
    for (const detected of faces) {
      let first = 0.46;
      let second = 0;
      let match: string | undefined;
      for (const group of groups) {
        if (used.has(group.id)) continue;
        const score = group.vector.reduce((sum, value, i) => sum + value * detected.vector[i], 0);
        if (score > first) {
          second = match ? first : second;
          first = score;
          match = group.id;
        } else if (score > second) second = score;
      }
      if (!match || first - second < 0.045) {
        match = crypto.randomUUID();
        store.run(
          'INSERT INTO face_groups(id,album_id,embedding) VALUES(?,?,?)',
          match,
          job.album_id,
          JSON.stringify(detected.vector),
        );
      }
      used.add(match);
      store.run(
        'INSERT OR IGNORE INTO face_links(album_id,person,photo,box) VALUES(?,?,?,?)',
        job.album_id,
        match,
        job.id,
        JSON.stringify(detected.box),
      );
    }
    store.run("UPDATE photos SET face_state='done' WHERE id=?", job.id);
    return true;
  });
  if (applied) store.changed(job.album_id);
}

export function startFaceJobs(store: Store) {
  let running = false;
  let stopped = false;
  let retryModelsAfter = 0;
  const tick = setInterval(async () => {
    if (running || stopped || Date.now() < retryModelsAfter) return;
    const job = store.get<PhotoJob>(
      `SELECT p.id,p.album_id,a.face_epoch FROM photos p JOIN albums a ON a.id=p.album_id
      WHERE p.face_state='pending' AND a.face_consent=1 AND a.cleanup_at IS NULL AND a.expires_at>? ORDER BY p.rowid LIMIT 1`,
      now(),
    );
    if (!job) return;
    running = true;
    try {
      try {
        await faceSessions();
      } catch (error) {
        retryModelsAfter = Date.now() + 60_000;
        if (!stopped) console.error('Face models are unavailable. Retrying in one minute.', error);
        return;
      }
      if (stopped) return;
      attachFaces(store, job, await readFaces(store.mediaPath(job.album_id, job.id)));
    } catch (error) {
      if (!stopped) {
        console.error(
          'Face grouping could not process a preview:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        const album = store.album(job.album_id);
        if (album?.face_consent && album.face_epoch === job.face_epoch) {
          store.run("UPDATE photos SET face_state='failed' WHERE id=?", job.id);
          store.changed(job.album_id);
        }
      }
    } finally {
      running = false;
    }
  }, 250);
  return () => {
    stopped = true;
    clearInterval(tick);
  };
}
