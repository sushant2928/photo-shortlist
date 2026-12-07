import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SwipePhoto } from '../../mobile/SwipePhoto.tsx';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import {
  functions,
  lists,
  localActor,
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
} from '../../../shared/domain.ts';
import { endpoint } from '../../mobile/cloud.ts';
import {
  exportKit,
  originalAvailable,
  pickFromLibrary,
  processImports,
  purgeImages,
} from '../../mobile/files.ts';
import { problemText, useAlbum, useApp } from '../../mobile/state.tsx';
import { Banner, Button, colors, Field, GoalCard, Loading, Page, styles } from '../../mobile/ui.tsx';

type Card = ReturnType<typeof photoView>[number];
const filters = ['All photos', 'Unreviewed', 'Shortlisted', 'Maybe'] as ViewFilter[];
export default function AlbumScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = params.id || '';
  const { album, error: readError } = useAlbum(id);
  const { store, cloud, online } = useApp();
  const [list, setList] = useState<AlbumList>(lists[0]);
  const [filter, setFilter] = useState<ViewFilter>('All photos');
  const [event, setEvent] = useState<WeddingFunction | ''>('');
  const [person, setPerson] = useState<string | null>(null);
  const [active, setActive] = useState('');
  const [resume, setResume] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const saving = useRef(false);
  const [editing, setEditing] = useState(false);
  const [people, setPeople] = useState(false);
  const [approval, setApproval] = useState<{ candidates: string[]; ids: string[] } | null>(null);
  const [invitation, setInvitation] = useState<{ code: string; pin: string }>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);

  const shared = album?.mode === 'shared';
  const ready = !!album;
  const actor = album?.ownerId ?? localActor;
  const picks = useMemo(() => (album ? shortlist(album, list) : []), [album, list]);
  const picked = useMemo(() => new Set(picks), [picks]);
  const cards = useMemo(() => {
    if (!album) return [];
    const fromPerson = person ? new Set(album.people.find((p) => p.id === person)?.photoIds ?? []) : null;
    return photoView(album, list, actor, filter).filter(
      ({ photo }) => (!event || photo.event === event) && (!fromPerson || fromPerson.has(photo.id)),
    );
  }, [album, list, actor, filter, event, person]);
  const selected = cards.find((item) => item.photo.id === active);
  const matchedPerson = album?.people.find((p) => p.id === person);

  const sync = useCallback(() => {
    if (!shared || !online) return;
    void cloud
      .refresh(id, setStatus)
      .then((conflicts) => {
        setStatus('');
        if (conflicts) setError('A pick changed on another phone. The shared choice is shown.');
      })
      .catch((e) => {
        setStatus('Sync pending');
        setError(problemText(e));
      });
  }, [cloud, id, shared, online]);

  useEffect(() => {
    if (!ready || shared) return;
    let open = true;
    void processImports(store, id)
      .then(async () => {
        const rows = await store.jobErrors(id);
        if (open) setFailed(rows.map((row) => row.name + ' — ' + row.error));
      })
      .catch((e) => {
        if (open) setError(problemText(e));
      });
    return () => {
      open = false;
    };
  }, [id, store, ready, shared]);

  useEffect(() => {
    if (!shared) return;
    sync();
    const timer = setInterval(sync, 7000);
    return () => clearInterval(timer);
  }, [shared, sync]);

  useEffect(() => {
    void store.position(id, list, actor).then((row) => setResume(row?.photo ?? ''));
  }, [id, list, actor, store, album]);

  useEffect(() => {
    if (shared) void store.pending(id, actor).then((rows) => setPendingCount(rows.length));
  }, [id, actor, store, album, shared]);

  const run = async (work: () => Promise<unknown>) => {
    setError('');
    try {
      await work();
    } catch (error) {
      setError(problemText(error));
    }
  };

  const open = (photo: string) => {
    setActive(photo);
    void store.remember(id, list, actor, photo).catch((e) => setError(problemText(e)));
  };

  async function select(photo: string, answer: Decision, advance = false) {
    if (saving.current) return;
    saving.current = true;
    const index = cards.findIndex((c) => c.photo.id === photo);
    const remaining = [...cards.slice(index + 1), ...cards.slice(0, index)];
    const next =
      remaining.find((c) => c.mine === null)?.photo.id ??
      (cards[index]?.mine ? cards[index + 1]?.photo.id : undefined);
    await run(async () => {
      await store.setDecision(id, list, photo, actor, answer);
      if (advance) {
        if (next) open(next);
        else {
          setActive('');
          setStatus('Review complete. Your choices are saved.');
        }
      }
      sync();
    }).finally(() => {
      saving.current = false;
    });
  }

  async function importingPhotos() {
    if (importing) return;
    setImporting(true);
    await run(async () => {
      if (!(await pickFromLibrary(store, id))) return;
      await processImports(store, id);
      if (!album?.photos.length) {
        const first = (await store.album(id))?.photos[0];
        if (first) open(first.id);
      }
    });
    setImporting(false);
    void store.jobErrors(id).then((items) => setFailed(items.map((row) => row.name + ' — ' + row.error)));
  }

  if (album === undefined)
    return (
      <Page>
        <Loading text="Opening photo selection…" />
      </Page>
    );
  if (!album)
    return (
      <Page>
        <View style={styles.scroll}>
          <Banner text={readError || 'This album is unavailable.'} />
        </View>
      </Page>
    );
  const current = album;
  const subGoal = event ? current.goals[list].events[event] : undefined;
  const inFunction = event
    ? current.photos.filter((p) => p.event === event && picked.has(p.id)).length
    : 0;
  const final = current.finals[list];

  async function saveGoal(goal: Goal) {
    if (shared) {
      if (!online) throw new Error('Reconnect to change shared goals.');
      await cloud.api.goal(id, list, goal);
      await cloud.update(id);
    } else await store.goal(id, list, goal);
    setEditing(false);
  }

  async function changeFunction(photo: string, functionName: WeddingFunction) {
    if (shared) {
      if (!online) throw new Error('Reconnect to move a shared photo.');
      await cloud.api.event(id, photo, functionName);
      await cloud.update(id);
    } else await store.function(id, photo, functionName);
  }

  function exportApproved() {
    if (!final || exporting) return;
    const photos = final.photoIds
      .map((photoId) => current.photos.find((p) => p.id === photoId))
      .filter((p): p is Album['photos'][number] => !!p);
    const missing =
      photos.filter((p) => !originalAvailable(p)).length + final.photoIds.length - photos.length;
    const send = () => {
      setExporting(true);
      void run(async () => {
        const handoff =
          shared && online ? await cloud.api.exported(id).catch(() => undefined) : undefined;
        await exportKit(id, list, final.revision, photos, handoff?.inquiry);
      }).finally(() => setExporting(false));
    };
    if (!shared && missing)
      Alert.alert(
        'Originals unavailable on this phone',
        missing + ' approved files are currently unavailable. The kit can still include their filenames.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Share kit', onPress: send },
        ],
      );
    else send();
  }

  function confirmDelete() {
    Alert.alert(
      'Delete this album?',
      shared
        ? 'Hosted previews and face data will be removed for everyone.'
        : 'Picks and album progress on this phone will be removed.',
      [
        { text: 'Keep album', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () =>
            void run(async () => {
              if (shared) await cloud.api.remove(id);
              await store.remove(id);
              purgeImages(id);
              router.replace('/');
            }),
        },
      ],
    );
  }

  const listHeader = (
    <View style={mobile.header}>
      <View style={styles.between}>
        <Text style={styles.h2}>{current.photos.length ? 'Your photos' : 'Add your first photos'}</Text>
        <Button
          appearance="quiet"
          label={advanced ? 'Close options' : 'Options'}
          onPress={() => setAdvanced(!advanced)}
        />
      </View>
      {!current.photos.length && (
        <Text style={styles.body}>
          {shared
            ? 'Import photos from the browser companion.'
            : 'Choose wedding photos from your gallery. You can add more any time.'}
        </Text>
      )}
      {current.photos.length > 0 && (
        <>
          <GoalCard
            count={picks.length}
            goal={current.goals[list].target}
            name={list === lists[0] ? 'Shortlisted' : list}
          />
          {cards.length > 0 && (
            <Button
              appearance="primary"
              label={cards.some((c) => c.mine === null) ? 'Start swiping' : 'Review photos'}
              onPress={() =>
                open(
                  (
                    cards.find((c) => c.photo.id === resume && c.mine === null) ??
                    cards.find((c) => c.mine === null) ??
                    cards[0]
                  ).photo.id,
                )
              }
            />
          )}
        </>
      )}
      {advanced && (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.row}
          >
            {lists.map((value) => (
              <Button
                label={value}
                key={value}
                selected={list === value}
                onPress={() => {
                  setList(value);
                  setActive('');
                }}
              />
            ))}
          </ScrollView>
          <View style={styles.between}>
            {!!subGoal && <GoalCard count={inFunction} goal={subGoal} name={event || undefined} />}
            <Button appearance="quiet" label="Edit goals" onPress={() => setEditing(true)} />
          </View>
        </>
      )}
      <View style={styles.row}>
        {!shared && (
          <Button
            label={importing ? 'Importing…' : 'Add photos'}
            appearance={current.photos.length ? 'outline' : 'primary'}
            disabled={importing}
            onPress={() => void importingPhotos()}
          />
        )}
        {advanced && !shared && !!endpoint && (
          <Button
            label="Choose together"
            onPress={() => router.push({ pathname: '/account', params: { album: id } })}
          />
        )}
        {shared && (advanced || !current.photos.length) && (
          <>
            <Button
              label="Open laptop companion"
              onPress={() => void run(() => Linking.openURL(endpoint + '/album/' + id))}
            />
            <Button
              label={invitation ? 'Share invitation' : 'Invite family'}
              disabled={!invitation && !online}
              onPress={() =>
                void run(async () => {
                  const currentInvite = invitation ?? (await cloud.api.invite(id));
                  setInvitation(currentInvite);
                  await Share.share({
                    message:
                      'Choose our wedding photos: ' +
                      endpoint +
                      '/invite/' +
                      currentInvite.code +
                      '\nAlbum PIN: ' +
                      currentInvite.pin,
                  });
                })
              }
            />
            <Button
              label="Save previews offline"
              disabled={!online || !current.photos.some((p) => p.preview.startsWith('/api/'))}
              onPress={() =>
                void run(async () => {
                  setStatus('Saving previews…');
                  try {
                    await cloud.download(current, (n) => setStatus(n + ' previews saved'));
                  } finally {
                    setStatus('');
                  }
                })
              }
            />
          </>
        )}
      </View>
      {(status || pendingCount > 0) && (
        <Text accessibilityLiveRegion="polite" style={styles.meta}>
          {[status, pendingCount ? pendingCount + ' picks pending sync' : ''].filter(Boolean).join(' · ')}
        </Text>
      )}
      {!!failed.length && (
        <Banner text={failed.length + ' originals could not be read. Select them again to retry.'} />
      )}
      <Banner text={error || readError} />
      {final && (
        <View style={[styles.panel, { backgroundColor: colors.mint }]}>
          <Text style={styles.title}>Approved version {final.revision}</Text>
          <Text style={styles.meta}>{final.photoIds.length} photos ready for handoff</Text>
          <Button
            label={exporting ? 'Preparing…' : 'Share photographer kit'}
            disabled={exporting}
            onPress={exportApproved}
          />
        </View>
      )}
      <View style={styles.row}>
        {!!picks.length && (
          <Button
            label="Finish shortlist"
            appearance="primary"
            disabled={!picks.length || (shared && !online)}
            onPress={() => {
              setApproval({ ids: picks, candidates: picks });
            }}
          />
        )}
        {(picks.length > 0 || current.votes.length > 0) && (
          <Button
            label="Undo last pick"
            onPress={() =>
              void run(async () => {
                const photo = await store.undo(id, list, actor);
                if (photo) {
                  setResume(photo);
                  sync();
                } else setStatus('No picks to undo.');
              })
            }
          />
        )}
        {shared && advanced && (
          <Button label="People" selected={!!person} onPress={() => setPeople(true)} />
        )}
      </View>
      {advanced && (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.row}
          >
            <Button
              label="All functions"
              selected={!event}
              onPress={() => {
                setEvent('');
                setActive('');
              }}
            />
            {functions.map((value) => (
              <Button
                label={value}
                selected={event === value}
                key={value}
                onPress={() => {
                  setEvent(value);
                  setActive('');
                }}
              />
            ))}
          </ScrollView>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.row}
          >
            {(shared ? ([...filters, 'Both partners', ...sides] as ViewFilter[]) : filters).map(
              (value) => (
                <Button
                  label={value}
                  selected={filter === value}
                  key={value}
                  onPress={() => {
                    setFilter(value);
                    setActive('');
                  }}
                />
              ),
            )}
          </ScrollView>
        </>
      )}
      {current.photos.length > 0 && (
        <View style={styles.row}>
          <Button
            label={'All · ' + current.photos.length}
            selected={filter === 'All photos'}
            onPress={() => {
              setFilter('All photos');
              setPerson(null);
              setEvent('');
            }}
          />
          <Button
            label={'Shortlist · ' + picks.length}
            selected={filter === 'Shortlisted'}
            onPress={() => {
              setFilter('Shortlisted');
              setPerson(null);
              setEvent('');
            }}
          />
          {!!person && (
            <Button
              label={'Clear ' + (matchedPerson?.name || 'person filter')}
              onPress={() => setPerson(null)}
            />
          )}
          {!!event && <Button label={'Clear ' + event} onPress={() => setEvent('')} />}
        </View>
      )}
    </View>
  );

  return (
    <Page>
      <Stack.Screen options={{ title: current.title }} />
      <FlatList
        data={cards}
        keyExtractor={(item) => item.photo.id}
        numColumns={2}
        style={{ flex: 1 }}
        contentContainerStyle={mobile.grid}
        ListHeaderComponent={listHeader}
        columnWrapperStyle={mobile.columns}
        initialNumToRender={12}
        maxToRenderPerBatch={20}
        ListEmptyComponent={
          current.photos.length ? (
            <View style={styles.empty}>
              <Text style={styles.body}>No photos match this view.</Text>
            </View>
          ) : null
        }
        ListFooterComponent={
          advanced ? (
            <Button
              label="Delete album"
              appearance="quiet"
              disabled={!!shared && !online}
              onPress={confirmDelete}
            />
          ) : null
        }
        renderItem={({ item }) => (
          <View style={[mobile.card, item.mine === 'yes' && { borderColor: colors.accent }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={'Review ' + item.photo.filename}
              onPress={() => open(item.photo.id)}
            >
              <Image
                source={cloud.source(item.photo)}
                contentFit="cover"
                recyclingKey={item.photo.id}
                style={mobile.thumbnail}
              />
            </Pressable>
            <View style={[styles.between, { padding: 6 }]}>
              <Text style={[styles.meta, { flex: 1 }]} numberOfLines={1}>
                {item.photo.filename}
              </Text>
              <Button
                label={item.mine === 'yes' ? '✓' : 'Pick'}
                selected={item.mine === 'yes'}
                onPress={() => void select(item.photo.id, item.mine === 'yes' ? null : 'yes')}
              />
            </View>
            {item.pickers.length > 0 && (
              <Text style={[styles.meta, { paddingHorizontal: 7, paddingBottom: 6 }]} numberOfLines={2}>
                {item.pickers.map((p) => p.name).join(', ')}
              </Text>
            )}
          </View>
        )}
      />
      {selected && (
        <PhotoViewer
          count={picks.length}
          goal={current.goals[list].target}
          card={selected}
          error={error}
          position={cards.indexOf(selected) + 1}
          total={cards.length}
          close={() => setActive('')}
          answer={(answer) => void select(selected.photo.id, answer, true)}
          change={(value) => void run(() => changeFunction(selected.photo.id, value))}
          removePerson={
            shared && online && matchedPerson
              ? () =>
                  void run(async () => {
                    await cloud.api.person(id, {
                      personId: matchedPerson.id,
                      removePhoto: selected.photo.id,
                    });
                    await cloud.update(id);
                    setActive('');
                  })
              : undefined
          }
          move={(direction) => {
            const next = cards[cards.indexOf(selected) + direction];
            if (next) open(next.photo.id);
          }}
        />
      )}
      {editing && (
        <GoalEditor
          list={list}
          goal={current.goals[list]}
          close={() => setEditing(false)}
          save={saveGoal}
        />
      )}
      {people && (
        <PeopleSheet
          album={current}
          picked={picked}
          close={() => setPeople(false)}
          choose={(value) => {
            setPerson(value);
            setPeople(false);
            setActive('');
          }}
          reload={() => cloud.update(id)}
        />
      )}
      {approval && (
        <Modal visible onRequestClose={() => setApproval(null)} animationType="slide">
          <Page>
            <View style={[styles.scroll, { flex: 1 }]}>
              <Text style={styles.h2}>Approve {list}</Text>
              <Text style={styles.body}>
                {approval.ids.length} photos selected. Later picks leave this approved version intact.
              </Text>
              <Banner text={error} />
              <FlatList
                data={approval.candidates}
                keyExtractor={(x) => x}
                renderItem={({ item }) => (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: approval.ids.includes(item) }}
                    style={[styles.between, styles.panel]}
                    onPress={() => {
                      setApproval(
                        (prev) =>
                          prev && {
                            ...prev,
                            ids: prev.ids.includes(item)
                              ? prev.ids.filter((x) => x !== item)
                              : [...prev.ids, item],
                          },
                      );
                    }}
                  >
                    <Text style={styles.body}>
                      {current.photos.find((p) => p.id === item)?.filename || item}
                    </Text>
                    <Text style={styles.title}>{approval.ids.includes(item) ? '✓' : '○'}</Text>
                  </Pressable>
                )}
              />
              <Button
                label="Lock selection"
                appearance="primary"
                disabled={!approval.ids.length || (!!shared && !online)}
                onPress={() =>
                  void run(async () => {
                    if (shared) {
                      await cloud.api.approve(id, list, approval.ids);
                      await cloud.update(id);
                    } else await store.approve(id, list, approval.ids);
                    setApproval(null);
                  })
                }
              />
              <Button label="Cancel" onPress={() => setApproval(null)} />
            </View>
          </Page>
        </Modal>
      )}
    </Page>
  );
}

function PhotoViewer({
  card,
  error,
  position,
  total,
  count,
  goal,
  close,
  answer,
  change,
  move,
  removePerson,
}: {
  card: Card;
  count: number;
  goal: number;
  error: string;
  position: number;
  total: number;
  close: () => void;
  answer: (answer: Choice) => void;
  change: (name: WeddingFunction) => void;
  move: (direction: number) => void;
  removePerson?: () => void;
}) {
  const { cloud } = useApp();
  const [moving, setMoving] = useState(false);
  return (
    <Modal visible animationType="fade" onRequestClose={close}>
      <SafeAreaView style={styles.screen}>
        <View style={[styles.scroll, { flex: 1 }]}>
          <View style={styles.between}>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={styles.title}>{card.photo.filename}</Text>
              <Text style={styles.meta}>
                {position} of {total} · {card.photo.event}
              </Text>
            </View>
            <Button label="Close" onPress={close} />
          </View>
          <Banner text={error} />
          <Text style={[styles.meta, count > goal && { color: colors.red }]}>
            {count} of {goal} shortlisted
          </Text>
          <SwipePhoto
            key={card.photo.id}
            source={cloud.source(card.photo)}
            description={card.photo.filename}
            decide={answer}
          />
          <View style={styles.between}>
            <Button
              label="Previous"
              disabled={position === 1}
              appearance="quiet"
              onPress={() => move(-1)}
            />
            <Button label="Set event" appearance="quiet" onPress={() => setMoving(!moving)} />
            <Button
              label="Next"
              disabled={position === total}
              appearance="quiet"
              onPress={() => move(1)}
            />
          </View>
          {moving && (
            <View style={styles.row}>
              {functions.map((value) => (
                <Button
                  label={value}
                  key={value}
                  selected={value === card.photo.event}
                  onPress={() => {
                    change(value);
                    setMoving(false);
                  }}
                />
              ))}
            </View>
          )}
          {removePerson && <Button label="Remove photo from this person" onPress={removePerson} />}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function GoalEditor({
  list,
  goal,
  close,
  save,
}: {
  list: AlbumList;
  goal: Goal;
  close: () => void;
  save: (goal: Goal) => Promise<void>;
}) {
  const [target, setTarget] = useState(String(goal.target));
  const [events, setEvents] = useState(() =>
    Object.fromEntries(
      functions.map((value) => [
        value,
        goal.events[value] === undefined ? '' : String(goal.events[value]),
      ]),
    ),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const sub: Goal['events'] = {};
      for (const value of functions) if (events[value].trim()) sub[value] = parseGoal(events[value]);
      await save({ target: parseGoal(target), events: sub });
    } catch (error) {
      setError(problemText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <Page>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.h2}>Goals for {list}</Text>
          <Field label="Photo goal" value={target} onChangeText={setTarget} keyboardType="number-pad" />
          {functions.map((value) => (
            <Field
              label={value}
              key={value}
              placeholder="Optional"
              value={events[value]}
              keyboardType="number-pad"
              onChangeText={(text) => setEvents((previous) => ({ ...previous, [value]: text }))}
            />
          ))}
          <Banner text={error} />
          <Button label="Save goals" appearance="primary" disabled={busy} onPress={() => void submit()} />
          <Button label="Cancel" onPress={close} />
        </ScrollView>
      </Page>
    </Modal>
  );
}

function PeopleSheet({
  album,
  picked,
  close,
  choose,
  reload,
}: {
  album: Album;
  picked: Set<string>;
  close: () => void;
  choose: (id: string) => void;
  reload: () => Promise<Album | null>;
}) {
  const { cloud, online } = useApp();
  const [error, setError] = useState('');
  const sorted = [...album.people].sort(
    (a, b) => Number(b.starred) - Number(a.starred) || b.photoIds.length - a.photoIds.length,
  );
  async function change(task: () => Promise<unknown>) {
    setError('');
    try {
      await task();
      await reload();
    } catch (error) {
      setError(problemText(error));
    }
  }
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <Page>
        <FlatList
          data={sorted}
          keyExtractor={(p) => p.id}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={{ gap: 9 }}>
              <View style={styles.between}>
                <Text style={styles.h2}>People</Text>
                <Button label="Close" onPress={close} />
              </View>
              <Text style={styles.body}>
                {album.faceConsent
                  ? (album.faceProgress?.scanned ?? 0) +
                    ' of ' +
                    (album.faceProgress?.total ?? 0) +
                    ' previews grouped'
                  : 'Allow face grouping on uploaded previews. Face data is deleted at album expiry or when you turn grouping off.'}
              </Text>
              <Button
                disabled={!online}
                label={album.faceConsent ? 'Turn off and clear face data' : 'Allow face grouping'}
                onPress={() => void change(() => cloud.api.consent(album.id, !album.faceConsent))}
              />
              {album.members.some((m) => m.role === 'guest') && (
                <View style={styles.panel}>
                  <Text style={styles.title}>Partner for mutual picks</Text>
                  <View style={styles.row}>
                    {album.members
                      .filter((m) => m.role === 'guest')
                      .map((member) => (
                        <Button
                          key={member.id}
                          disabled={!online}
                          label={member.name}
                          selected={album.partnerId === member.id}
                          onPress={() =>
                            void change(() =>
                              cloud.api.partner(
                                album.id,
                                album.partnerId === member.id ? null : member.id,
                              ),
                            )
                          }
                        />
                      ))}
                  </View>
                </View>
              )}
              <Banner text={error} />
            </View>
          }
          renderItem={({ item }) => (
            <PersonRow
              item={item}
              all={sorted}
              count={item.photoIds.filter((id) => picked.has(id)).length}
              open={() => choose(item.id)}
              change={(data) =>
                void change(() => cloud.api.person(album.id, { personId: item.id, ...data }))
              }
            />
          )}
        />
      </Page>
    </Modal>
  );
}

function PersonRow({
  item,
  all,
  count,
  open,
  change,
}: {
  item: Person;
  all: Person[];
  count: number;
  open: () => void;
  change: (data: { name?: string; star?: boolean; mergeInto?: string }) => void;
}) {
  const { cloud, online } = useApp();
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(item.name ?? '');
  return (
    <View style={styles.panel}>
      <View style={styles.between}>
        {item.cover && (
          <Image style={mobile.face} cachePolicy="none" source={cloud.source({ preview: item.cover })} />
        )}
        <Pressable style={{ flex: 1 }} onPress={open} accessibilityRole="button">
          <Text style={styles.title}>{item.name || 'Unnamed person'}</Text>
          <Text style={styles.meta}>
            {count} of {item.photoIds.length} shortlisted
          </Text>
        </Pressable>
        <Button
          label={item.starred ? '★' : '☆'}
          disabled={!online}
          onPress={() => change({ star: !item.starred })}
        />
        <Button label={edit ? 'Done' : 'Edit'} disabled={!online} onPress={() => setEdit(!edit)} />
      </View>
      {edit && (
        <>
          <Field label="Person name" value={name} onChangeText={setName} maxLength={60} />
          <Button label="Save name" disabled={!online} onPress={() => change({ name })} />
          {all.some((p) => p.name && p.id !== item.id) && (
            <>
              <Text style={styles.meta}>Merge this group into</Text>
              <ScrollView horizontal contentContainerStyle={styles.row}>
                {all
                  .filter((p) => p.name && p.id !== item.id)
                  .map((p) => (
                    <Button key={p.id} label={p.name!} onPress={() => change({ mergeInto: p.id })} />
                  ))}
              </ScrollView>
            </>
          )}
        </>
      )}
    </View>
  );
}

const mobile = StyleSheet.create({
  header: { gap: 12, paddingBottom: 13 },
  grid: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 22, gap: 10 },
  columns: { gap: 9 },
  card: {
    flex: 0.5,
    borderColor: colors.line,
    borderWidth: 1,
    backgroundColor: colors.surface,
    borderRadius: 11,
    overflow: 'hidden',
  },
  thumbnail: { width: '100%', aspectRatio: 1.25, backgroundColor: colors.rose },
  viewer: { flex: 1, minHeight: 200, backgroundColor: '#291f27', borderRadius: 12, overflow: 'hidden' },
  face: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.rose },
});
