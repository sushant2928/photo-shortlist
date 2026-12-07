import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';

const models = [
  {
    filename: 'yunet.onnx',
    url: 'https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx',
    size: 232_589,
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  {
    filename: 'sface.onnx',
    url: 'https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec.onnx',
    size: 38_696_353,
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
  },
] as const;

type Model = (typeof models)[number];

async function verify(path: string, model: Model) {
  const info = await stat(path);
  if (!info.isFile() || info.size !== model.size) {
    throw new Error(`Unexpected size for ${model.filename}.`);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== model.sha256) {
    throw new Error(`Checksum mismatch for ${model.filename}.`);
  }
}

async function prepareModel(directory: string, model: Model) {
  const destination = resolve(directory, model.filename);
  try {
    await verify(destination, model);
    return destination;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const temporary = destination + '.' + randomUUID() + '.part';
  try {
    const response = await fetch(model.url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok || !response.body) {
      throw new Error(`Could not download ${model.filename} (HTTP ${response.status}).`);
    }
    await pipeline(
      response.body as ReadableStream<Uint8Array>,
      createWriteStream(temporary, { flags: 'wx' }),
    );
    await verify(temporary, model);
    await rename(temporary, destination);
    return destination;
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function prepareFaceModels() {
  const directory = resolve('assets/models');
  await mkdir(directory, { recursive: true });
  return Promise.all(models.map((model) => prepareModel(directory, model)));
}
