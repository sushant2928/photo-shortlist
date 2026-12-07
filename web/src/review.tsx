import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { type Api, type Session } from '../../shared/api.ts';
import {
  albumFunctions,
  goalStatus,
  lists,
  parseGoal,
  photoView,
  shortlist,
  sides,
  type Album,
  type AlbumList,
  type Choice,
  type Decision,
  type Goal,
  type Person,
  type ViewFilter,
  type WeddingFunction,
} from '../../shared/domain.ts';
import { makeKit } from '../../shared/kit.ts';
import { newId } from './id.ts';

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Try again.';
}

function download(bytes: Uint8Array, filename: string) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function Review({ api, id, session }: { api: Api; id: string; session: Session }) {
  const [album, setAlbum] = useState<Album>();
  const [list, setList] = useState<AlbumList>(lists[0]);
  const [filter, setFilter] = useState<ViewFilter>('All photos');
  const [event, setEvent] = useState<WeddingFunction | ''>('');
  const [person, setPerson] = useState<string>();
  const [personOpen, setPersonOpen] = useState(false);
  const [error, setError] = useState('');
  const [active, setActive] = useState('');
  const [lockIds, setLockIds] = useState<string[] | null>(null);
  const [history, setHistory] = useState<{ list: AlbumList; photoId: string; decision: Decision }[]>([]);
  const [working, setWorking] = useState<Set<string>>(new Set());
  const [maxCards, setMaxCards] = useState(60);
  const [showGoal, setShowGoal] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const gate = useRef(new Set<string>());
  const position = 'wedding-position:' + id + ':' + session.id;
  const touch = useRef<[number, number] | null>(null);
  const owner = session.kind === 'organiser';
  const refresh = useCallback(async () => {
    const update = await api.album(id);
    if (update) setAlbum((old) => (old && old.revision > update.revision ? old : update));
  }, [api, id]);

  useEffect(() => {
    void refresh().catch((e) => setError(message(e)));
    const events = new EventSource(api.url('/api/albums/' + id + '/events'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    events.onmessage = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh().catch((e) => setError(message(e))), 100);
    };
    events.addEventListener('closed', () => {
      setAlbum(undefined);
      setError('Access to this wedding has ended.');
      events.close();
    });
    const reconcile = () => void refresh().catch((e) => setError(message(e)));
    window.addEventListener('online', reconcile);
    window.addEventListener('focus', reconcile);
    return () => {
      clearTimeout(timer);
      events.close();
      window.removeEventListener('online', reconcile);
      window.removeEventListener('focus', reconcile);
    };
  }, [api, id, refresh]);

  const picks = useMemo(() => (album ? shortlist(album, list) : []), [album, list]);
  const pickSet = useMemo(() => new Set(picks), [picks]);
  const cards = useMemo(() => {
    if (!album) return [];
    const belonging = person ? new Set(album.people.find((p) => p.id === person)?.photoIds ?? []) : null;
    return photoView(album, list, session.id, filter).filter(
      ({ photo }) => (!event || photo.event === event) && (!belonging || belonging.has(photo.id)),
    );
  }, [album, list, session.id, filter, event, person]);

  const selected = cards.find((c) => c.photo.id === active);
  const final = album?.finals[list];

  async function act(work: () => Promise<unknown>) {
    setError('');
    setPending((n) => n + 1);
    try {
      await work();
      await refresh();
    } catch (error) {
      setError(message(error));
    } finally {
      setPending((n) => n - 1);
    }
  }

  function openPhoto(photoId: string) {
    setActive(photoId);
    localStorage.setItem(position, photoId);
  }

  async function pick(
    photoId: string,
    decision: Decision,
    advance: boolean,
    undo?: { list: AlbumList; photoId: string; decision: Decision },
  ) {
    const targetList = undo?.list ?? list;
    const key = targetList + photoId;
    if (!album || gate.current.has(key)) return;
    gate.current.add(key);
    setWorking(new Set(gate.current));
    setError('');
    const current = album.votes.find(
      (v) => v.list === targetList && v.photoId === photoId && v.memberId === session.id,
    );
    try {
      const result = await api.vote(id, {
        photoId,
        list: targetList,
        decision,
        baseVersion: current?.version ?? 0,
        opId: newId(),
      });
      if (result.applied) {
        if (undo) setHistory((values) => values.filter((entry) => entry !== undo));
        else
          setHistory((values) => [
            ...values,
            { list: targetList, photoId, decision: current?.decision ?? null },
          ]);
        if (advance) {
          const index = cards.findIndex((c) => c.photo.id === photoId);
          const next = cards[index + 1];
          if (next) openPhoto(next.photo.id);
          else setActive('');
        }
      } else setError('This pick changed in another session. Try again.');
      await refresh();
    } catch (error) {
      setError(message(error));
    } finally {
      gate.current.delete(key);
      setWorking(new Set(gate.current));
    }
  }

  const undo = [...history].reverse().find((h) => h.list === list);

  if (!album)
    return (
      <p role={error ? 'alert' : 'status'} className="panel">
        {error || 'Loading photo previews…'}
      </p>
    );
  const functions = albumFunctions(album);
  const status = goalStatus(picks.length, album.goals[list].target);
  const eventCount = event
    ? album.photos.filter((p) => p.event === event && pickSet.has(p.id)).length
    : 0;
  const subTarget = event ? album.goals[list].events[event] : undefined;
  const sub = subTarget ? goalStatus(eventCount, subTarget) : null;
  const activePerson = album.people.find((p) => p.id === person);
  const partnerId = album.partnerId ?? '';

  async function saveGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    await act(async () => {
      const goal: Goal = { target: parseGoal(String(fields.get('goal'))), events: {} };
      for (const { id: functionName } of functions) {
        const value = String(fields.get(functionName) || '').trim();
        if (value) goal.events[functionName] = parseGoal(value);
      }
      await api.goal(id, list, goal);
      setShowGoal(false);
    });
  }

  const visible = activePerson ? 'Photos of ' + (activePerson.name || 'this person') : 'Review photos';
  return (
    <>
      {owner && (
        <a href={'/album/' + id} className="back-link">
          ← Album and uploads
        </a>
      )}
      <div className="title-line review-title">
        <div>
          <span className="eyebrow">
            {session.kind === 'guest'
              ? 'CHOOSING AS ' + session.name.toUpperCase()
              : 'YOUR SHARED WEDDING'}
          </span>
          <h1>{album.title}</h1>
        </div>
        {owner && <button onClick={() => setShowGoal(!showGoal)}>Edit goals</button>}
      </div>

      <section className="review-bar" aria-label="Shortlist progress">
        <label>
          Album
          <select
            value={list}
            onChange={(e) => {
              setList(e.target.value as AlbumList);
              setLockIds(null);
              setActive('');
              setShowGoal(false);
            }}
          >
            {lists.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <div className={'goal ' + (status.over ? 'over' : '')}>
          <strong>
            {picks.length} / {album.goals[list].target}
          </strong>
          <span>{status.text}</span>
        </div>
        {sub && (
          <div className={'goal ' + (sub.over ? 'over' : '')}>
            <strong>
              {eventCount} / {subTarget}
            </strong>
            <span>
              {functions.find((item) => item.id === event)?.name ?? event} · {sub.text}
            </span>
          </div>
        )}
        {owner && (
          <button
            className="primary"
            disabled={!picks.length || pending > 0}
            onClick={() => setLockIds(picks)}
          >
            Review to approve
          </button>
        )}
      </section>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {showGoal && (
        <form className="panel stack" onSubmit={saveGoal}>
          <h2>Goals for {list}</h2>
          <div className="goal-fields">
            <label>
              Album goal
              <input name="goal" type="number" min={1} defaultValue={album.goals[list].target} required />
            </label>
            {functions.map(({ id, name }) => (
              <label key={id}>
                {name}
                <input
                  name={id}
                  type="number"
                  min={1}
                  placeholder="Optional"
                  defaultValue={album.goals[list].events[id]}
                />
              </label>
            ))}
          </div>
          <div className="choices">
            <button className="primary" disabled={pending > 0}>
              Save goals
            </button>
            <button type="button" onClick={() => setShowGoal(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {lockIds && owner && (
        <section className="panel stack">
          <h2>Approve {list}</h2>
          <p>
            Choose the exact {lockIds.length} photos to send. Later votes leave this approved version
            intact.
          </p>
          <div className="approval-list">
            {picks.map((photoId) => {
              const photo = album.photos.find((p) => p.id === photoId)!;
              return (
                <label key={photoId}>
                  <input
                    type="checkbox"
                    checked={lockIds.includes(photoId)}
                    onChange={(e) =>
                      setLockIds((ids) =>
                        e.target.checked
                          ? [...(ids ?? []), photoId]
                          : (ids ?? []).filter((p) => p !== photoId),
                      )
                    }
                  />
                  {photo.filename}
                </label>
              );
            })}
          </div>
          <div className="choices">
            <button
              className="primary"
              disabled={!lockIds.length || pending > 0}
              onClick={() =>
                void act(async () => {
                  await api.approve(id, list, lockIds);
                  setLockIds(null);
                })
              }
            >
              Lock selection
            </button>
            <button onClick={() => setLockIds(null)}>Cancel</button>
          </div>
        </section>
      )}

      {final && owner && (
        <div className="final-bar">
          <div>
            <strong>Approved version {final.revision}</strong>
            <span>{final.photoIds.length} photos ready for your photographer</span>
          </div>
          <button
            disabled={pending > 0}
            onClick={() =>
              void act(async () => {
                const finalSet = new Set(final.photoIds);
                const handoff = await api.exported(id).catch(() => undefined);
                download(
                  makeKit(
                    album.photos.filter((p) => finalSet.has(p.id)),
                    list,
                    handoff?.inquiry,
                  ),
                  'Wedding-Photographer-Kit-v' + final.revision + '.zip',
                );
              })
            }
          >
            Download photographer kit
          </button>
        </div>
      )}

      <div className="toolbar">
        <label>
          Function
          <select
            value={event}
            onChange={(e) => {
              setEvent(e.target.value as WeddingFunction | '');
              setActive('');
            }}
          >
            <option value="">All functions</option>
            {functions.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Show
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value as ViewFilter);
              setActive('');
            }}
          >
            {(
              ['All photos', 'Unreviewed', 'Shortlisted', 'Maybe', 'Both partners', ...sides] as const
            ).map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <button aria-expanded={personOpen} onClick={() => setPersonOpen(!personOpen)}>
          People{person ? ' ✓' : ''}
        </button>
        {undo && (
          <button onClick={() => void pick(undo.photoId, undo.decision, false, undo)}>
            Undo last pick
          </button>
        )}
      </div>

      {personOpen && (
        <section className="panel people">
          <h2>People</h2>
          {album.faceConsent ? (
            <p className="muted">
              {album.faceProgress?.scanned ?? 0} of {album.faceProgress?.total ?? 0} previews grouped
              {album.faceProgress?.failed ? ' · ' + album.faceProgress.failed + ' could not be read' : ''}
            </p>
          ) : (
            <p>
              Enable grouping to organise faces in the uploaded previews. Saved face data is deleted when
              the album expires. You can disable grouping and delete it sooner.
            </p>
          )}
          {owner && (
            <button
              className={album.faceConsent ? 'quiet' : 'primary'}
              onClick={() => void act(() => api.consent(id, !album.faceConsent))}
            >
              {album.faceConsent ? 'Turn off and clear face data' : 'Allow face grouping'}
            </button>
          )}
          {person && (
            <button
              onClick={() => {
                setPerson(undefined);
                setMaxCards(60);
              }}
            >
              Clear person filter
            </button>
          )}
          <div className="people-grid">
            {[...album.people]
              .sort(
                (a, b) => Number(b.starred) - Number(a.starred) || b.photoIds.length - a.photoIds.length,
              )
              .slice(0, maxCards)
              .map((p) => (
                <PersonCard
                  key={p.id}
                  person={p}
                  people={album.people}
                  count={p.photoIds.filter((pid) => pickSet.has(pid)).length}
                  owner={owner}
                  show={() => {
                    setPerson(p.id);
                    setActive('');
                  }}
                  change={(value) => void act(() => api.person(id, { personId: p.id, ...value }))}
                />
              ))}
          </div>
          {album.people.length > maxCards && (
            <button onClick={() => setMaxCards((n) => n + 60)}>Show more people</button>
          )}
        </section>
      )}

      {owner && album.members.length > 1 && (
        <label className="partner-row">
          Partner for mutual picks
          <select
            aria-label="Partner for mutual picks"
            value={partnerId}
            onChange={(e) => void act(() => api.partner(id, e.target.value || null))}
          >
            <option value="">Choose a partner</option>
            {album.members
              .filter((m) => m.role === 'guest')
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
      )}

      <section aria-label={visible}>
        <div className="section-line">
          <h2>{visible}</h2>
          <span>{cards.length} photos</span>
          {!active &&
            localStorage.getItem(position) &&
            cards.some((c) => c.photo.id === localStorage.getItem(position)) && (
              <button className="quiet" onClick={() => openPhoto(localStorage.getItem(position)!)}>
                Resume
              </button>
            )}
        </div>
        {!cards.length && (
          <div className="empty">
            {album.photos.length
              ? 'No photos match these filters.'
              : 'Photos will appear as the organiser uploads them.'}
          </div>
        )}
        <div className="photo-grid">
          {cards.slice(0, maxCards).map(({ photo, mine, pickers }) => (
            <article key={photo.id} className={'photo-card ' + (mine === 'yes' ? 'picked' : '')}>
              <button
                className="photo-image"
                onClick={() => openPhoto(photo.id)}
                aria-label={'Review ' + photo.filename}
              >
                <img loading="lazy" src={photo.preview} alt={photo.filename} />
              </button>
              <div className="photo-caption">
                <span title={photo.filename}>{photo.filename}</span>
                <button
                  className="small"
                  aria-label={mine === 'yes' ? 'Remove pick' : 'Shortlist photo'}
                  aria-pressed={mine === 'yes'}
                  disabled={working.has(list + photo.id)}
                  onClick={() => void pick(photo.id, mine === 'yes' ? null : 'yes', false)}
                >
                  {mine === 'yes' ? '✓' : '+'}
                </button>
              </div>
              {pickers.length > 0 && (
                <small className="picks">{pickers.map((p) => p.name).join(', ')}</small>
              )}
            </article>
          ))}
        </div>
        {cards.length > maxCards && (
          <button className="more" onClick={() => setMaxCards((n) => n + 60)}>
            Load more photos
          </button>
        )}
      </section>

      {selected && (
        <div
          className="overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Review photo"
          onKeyDown={(event) => {
            const key = event.key;
            if (key === 'Escape') setActive('');
            const choice: Choice | undefined =
              key === 'ArrowLeft'
                ? 'skip'
                : key === 'ArrowUp'
                  ? 'maybe'
                  : key === 'ArrowRight'
                    ? 'yes'
                    : undefined;
            if (choice && !(event.target instanceof HTMLSelectElement)) {
              event.preventDefault();
              void pick(selected.photo.id, choice, true);
            }
          }}
        >
          <div className="viewer">
            <div className="viewer-top">
              <span>{selected.photo.filename}</span>
              <button autoFocus onClick={() => setActive('')}>
                Close
              </button>
            </div>
            <img
              src={selected.photo.preview}
              alt={selected.photo.filename}
              draggable={false}
              onTouchStart={(e) => {
                touch.current = [e.touches[0].clientX, e.touches[0].clientY];
              }}
              onTouchEnd={(e) => {
                if (!touch.current) return;
                const dx = e.changedTouches[0].clientX - touch.current[0],
                  dy = e.changedTouches[0].clientY - touch.current[1];
                touch.current = null;
                if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 65)
                  void pick(selected.photo.id, dx > 0 ? 'yes' : 'skip', true);
                else if (dy < -65) void pick(selected.photo.id, 'maybe', true);
              }}
            />
            <div className="decision-buttons">
              {(['skip', 'maybe', 'yes'] as const).map((value) => (
                <button
                  className={value}
                  key={value}
                  aria-pressed={selected.mine === value}
                  disabled={working.has(list + selected.photo.id)}
                  onClick={() => void pick(selected.photo.id, value, true)}
                >
                  {value[0].toUpperCase() + value.slice(1)}
                </button>
              ))}
            </div>
            <div className="viewer-bottom">
              <button
                className="quiet"
                onClick={() => {
                  const previous = cards[cards.findIndex((c) => c.photo.id === selected.photo.id) - 1];
                  if (previous) openPhoto(previous.photo.id);
                }}
              >
                ← Previous
              </button>
              <button
                className="quiet"
                onClick={() => {
                  const next = cards[cards.findIndex((c) => c.photo.id === selected.photo.id) + 1];
                  if (next) openPhoto(next.photo.id);
                }}
              >
                Next →
              </button>
              {owner && (
                <select
                  aria-label="Move photo to function"
                  value={selected.photo.event}
                  onChange={(e) =>
                    void act(() => api.event(id, selected.photo.id, e.target.value as WeddingFunction))
                  }
                >
                  {functions.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
              {owner && activePerson && (
                <button
                  onClick={() =>
                    void act(() =>
                      api.person(id, { personId: activePerson.id, removePhoto: selected.photo.id }),
                    )
                  }
                >
                  Remove from this person
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {owner && (
        <footer className="dangerzone">
          <button className="quiet danger" onClick={() => setRemoving(removing ? null : 'confirm')}>
            Delete shared album
          </button>
          {removing && (
            <div>
              <p>Delete hosted previews and face data for everyone?</p>
              <button
                className="danger"
                onClick={() =>
                  void api
                    .remove(id)
                    .then(() => location.assign('/'))
                    .catch((e) => setError(message(e)))
                }
              >
                Delete album
              </button>
              <button onClick={() => setRemoving(null)}>Keep album</button>
            </div>
          )}
        </footer>
      )}
    </>
  );
}

function PersonCard({
  person: p,
  people,
  count,
  owner,
  show,
  change,
}: {
  person: Person;
  people: Person[];
  count: number;
  owner: boolean;
  show: () => void;
  change: (change: { name?: string; star?: boolean; mergeInto?: string }) => void;
}) {
  return (
    <article className="person-card">
      <button className="person-face" onClick={show}>
        {p.cover && <img src={p.cover} alt="" loading="lazy" />}
        <span>
          <strong>{p.name || 'Unnamed person'}</strong>
          <small>
            {count} of {p.photoIds.length} shortlisted
          </small>
        </span>
      </button>
      <button
        className="small"
        aria-pressed={!!p.starred}
        aria-label={p.starred ? 'Unstar person' : 'Star person'}
        onClick={() => change({ star: !p.starred })}
      >
        {p.starred ? '★' : '☆'}
      </button>
      {owner && (
        <details>
          <summary>Edit</summary>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              change({ name: String(new FormData(event.currentTarget).get('name') || '') });
            }}
          >
            <label>
              Name
              <input name="name" defaultValue={p.name || ''} maxLength={60} />
            </label>
            <button>Save name</button>
          </form>
          <label>
            Merge into
            <select
              defaultValue=""
              onChange={(event) => {
                if (event.target.value) change({ mergeInto: event.target.value });
              }}
            >
              <option value="">Choose a named person</option>
              {people
                .filter((x) => x.name && x.id !== p.id)
                .map((x) => (
                  <option value={x.id} key={x.id}>
                    {x.name}
                  </option>
                ))}
            </select>
          </label>
        </details>
      )}
    </article>
  );
}
