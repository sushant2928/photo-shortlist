import { prepareFaceModels } from './models.ts';

void prepareFaceModels()
  .then(() => console.log('Verified the YuNet and SFace models.'))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
