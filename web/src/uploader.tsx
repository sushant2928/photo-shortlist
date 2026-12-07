import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Api, Offer, Session, Summary } from '../../shared/api.ts';
import { describe } from './main.tsx';
import {
  driveFiles,
  dropFiles,
  folderFiles,
  importPreviews,
  pendingUploads,
  prepareDrive,
  type ImportProgress,
  type Input,
} from './imports.ts';

export function Uploader({
  api,
  album,
  offer,
}: {
  api: Api;
  album: Summary;
  offer: Offer;
  session: Session;
}) {
  const [count, setCount] = useState(album.photos);
  const [queue, setQueue] = useState(0);
  const [progress, setProgress] = useState<ImportProgress>();
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState('');
  const [driveReady, setDriveReady] = useState(!offer.driveClientId);
  const [invite, setInvite] = useState<{ code: string; pin: string }>();
  const loading = useRef(false);
  const folders = useRef<HTMLInputElement>(null);
  useEffect(() => {
    folders.current?.setAttribute('webkitdirectory', '');
    if (offer.driveClientId)
      void prepareDrive()
        .then(() => setDriveReady(true))
        .catch(() => setDriveReady(!!offer.driveApiKey));
    void pendingUploads(album.id)
      .then((items) => setQueue(items.length))
      .catch(() => {});
  }, [album.id, offer.driveClientId, offer.driveApiKey]);

  async function start(getInputs: () => Promise<Input[]>) {
    if (loading.current) return;
    loading.current = true;
    setBusy(true);
    setError('');
    setProgress(undefined);
    try {
      const inputs = await getInputs();
      const existing = await api.album(album.id);
      await importPreviews(
        api,
        album.id,
        inputs,
        new Map(existing!.photos.map((p) => [p.digest, p.id])),
        setProgress,
      );
      setQueue((await pendingUploads(album.id)).length);
      setCount((await api.album(album.id))?.photos.length ?? count);
    } catch (error) {
      setError(describe(error));
    } finally {
      setBusy(false);
      loading.current = false;
    }
  }

  function fromDrive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const link = String(new FormData(event.currentTarget).get('link'));
    void start(() => driveFiles(link, offer.driveClientId, offer.driveApiKey));
  }

  const link = invite ? location.origin + '/invite/' + invite.code : '';
  return (
    <div className="uploader-layout">
      <section className="panel stack">
        <h2>Add photo previews</h2>
        <p>
          Full-resolution files stay in your folder. Your browser makes a preview of up to 300 KB from
          each photo.
        </p>
        <div
          className={'drop ' + (drag ? 'dragging' : '')}
          onDragOver={(event) => {
            event.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDrag(false);
            const files = dropFiles(event.dataTransfer);
            void start(() => files);
          }}
        >
          <div className="drop-icon" aria-hidden="true">
            ↑
          </div>
          <strong>Drop a photo folder here</strong>
          <p>Select a folder from your laptop or connected hard drive.</p>
          <button onClick={() => folders.current?.click()} disabled={busy}>
            Browse folder
          </button>
          <input
            ref={folders}
            hidden
            type="file"
            multiple
            onChange={(event) => {
              const inputs = folderFiles(Array.from(event.currentTarget.files || []));
              event.currentTarget.value = '';
              void start(async () => inputs);
            }}
          />
        </div>
        <form onSubmit={fromDrive} className="drive-form">
          <label>
            Google Drive folder link
            <input
              name="link"
              type="url"
              placeholder="https://drive.google.com/drive/folders/…"
              required
            />
          </label>
          <button type="submit" disabled={busy || !driveReady}>
            Import from Drive
          </button>
        </form>
        {busy && !progress && <p role="status">Opening your source…</p>}
        {progress && (
          <div className="upload-progress" role="status">
            <progress value={progress.done} max={progress.total || 1} />
            <span>
              {progress.total
                ? `${progress.done} of ${progress.total} processed`
                : 'No new photos found.'}
            </span>
            {progress.duplicates > 0 && <span>{progress.duplicates} exact copies skipped</span>}
            {progress.errors.length > 0 && (
              <details>
                <summary>{progress.errors.length} files need attention</summary>
                <ul>
                  {progress.errors.slice(0, 40).map((error, index) => (
                    <li key={index}>{error}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        {queue > 0 && (
          <button disabled={busy} onClick={() => void start(async () => [])}>
            Resume {queue} saved previews
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
      <aside className="stack">
        <section className="panel stack">
          <h2>Shared album</h2>
          <div className="upload-count">
            <strong>{count.toLocaleString()}</strong> / {offer.photoLimit.toLocaleString()} photos
          </div>
          <p className="muted">
            Previews and saved face data expire{' '}
            {album.expiresAt
              ? new Date(album.expiresAt).toLocaleDateString(undefined, { dateStyle: 'long' })
              : 'when hosting ends'}
            .
          </p>
        </section>
        <section className="panel stack">
          <h2>Invite family</h2>
          <p>Send the link and four-digit PIN. Guests choose in their browser.</p>
          <button
            onClick={() =>
              void api
                .invite(album.id)
                .then(setInvite)
                .catch((e) => setError(describe(e)))
            }
          >
            {invite ? 'Generate a new invite' : 'Create invitation'}
          </button>
          {invite && (
            <>
              <label>
                Invitation link
                <input value={link} readOnly onFocus={(e) => e.currentTarget.select()} />
              </label>
              <strong className="pin">PIN {invite.pin}</strong>
              <a
                className="button primary"
                href={
                  'https://wa.me/?text=' +
                  encodeURIComponent('Choose our wedding photos: ' + link + '\nAlbum PIN: ' + invite.pin)
                }
                target="_blank"
                rel="noreferrer"
              >
                Share on WhatsApp
              </a>
            </>
          )}
        </section>
      </aside>
    </div>
  );
}
