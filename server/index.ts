import { appFactory } from './app.ts';
import { settings } from './config.ts';
import { Store } from './store.ts';
import { startFaceJobs } from './face-jobs.ts';

const config = settings();
const store = new Store(config.dir);
const app = appFactory(store, config);
try {
  store.expire();
} catch (error) {
  console.error(error);
}
const cleanup = setInterval(() => {
  try {
    store.expire();
  } catch (error) {
    console.error(error);
  }
}, 60_000);

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log('Wedding Shortlist listening on port ' + config.port);
});
const stopFaces = startFaceJobs(store);
function stop() {
  stopFaces();
  clearInterval(cleanup);
  server.close(() => store.db.close());
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
