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
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { GalleryPhoto, GalleryTabs } from '../../mobile/AlbumGallery.tsx';
import { FunctionSettings } from '../../mobile/FunctionSettings.tsx';
import { SwipePhoto } from '../../mobile/SwipePhoto.tsx';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import {
  albumFunctions,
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
  type FunctionName,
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
import {
  Banner,
  Button,
  colors,
  Field,
  GoalCard,
  Loading,
  Page,
  ProgressBar,
  styles,
} from '../../mobile/ui.tsx';

type Card = ReturnType<typeof photoView>[number];
const filters: ViewFilter[] = ['All photos', 'Unreviewed', 'Shortlisted', 'Maybe'];

function nextReviewCard(cards: Card[], index: number) {
  if (index < 0) return undefined;
  const remaining = cards.slice(index + 1);
  return (
    remaining.find((card) => card.mine === null) ??
    cards.slice(0, index).find((card) => card.mine === null) ??
    (cards[index].mine ? remaining[0] : undefined)
  );
}
export default function AlbumScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = params.id || '';
  const { album, error: readError } = useAlbum(id);
  const { store, cloud, online } = useApp();
  const { width } = useWindowDimensions();
  const columns = width >= 680 ? 4 : 3;
  const tileWidth = Math.floor((width - 32 - (columns - 1) * 5) / columns);
  const [list, setList] = useState<AlbumList>(lists[0]);
  const [filter, setFilter] = useState<ViewFilter>('All photos');
  const [event, setEvent] = useState<WeddingFunction | ''>('');
  const [person, setPerson] = useState<string | null>(null);
  const [active, setActive] = useState('');
  const [resume, setResume] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [functionSettings, setFunctionSettings] = useState(false);
  const [functionFilter, setFunctionFilter] = useState(false);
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
  const allCards = useMemo(
    () => (album ? photoView(album, list, actor, 'All photos') : []),
    [album, list, actor],
  );
  const group = useMemo(() => {
    const fromPerson = person
      ? new Set(album?.people.find((item) => item.id === person)?.photoIds ?? [])
      : null;
    return allCards.filter(
      ({ photo }) => (!event || photo.event === event) && (!fromPerson || fromPerson.has(photo.id)),
    );
  }, [allCards, album?.people, event, person]);
  const cards = useMemo(() => {
    if (!album || filter === 'All photos') return group;
    const matching = new Set(photoView(album, list, actor, filter).map(({ photo }) => photo.id));
    return group.filter(({ photo }) => matching.has(photo.id));
  }, [album, list, actor, filter, group]);
  const visibleSelection = cards.find((item) => item.photo.id === active);
  const selected = visibleSelection ?? allCards.find((item) => item.photo.id === active);
  const viewerCards = visibleSelection ? cards : allCards;
  const viewerIndex = selected ? viewerCards.indexOf(selected) : -1;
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
    const next = advance ? nextReviewCard(viewerCards, viewerIndex)?.photo.id : undefined;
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
  const functions = albumFunctions(current);
  const functionsWithPhotos = new Set(current.photos.map((photo) => photo.event));
  const currentFunction = functions.find((item) => item.id === event);
  const reviewStart =
    cards.find((card) => card.photo.id === resume && card.mine === null) ??
    cards.find((card) => card.mine === null) ??
    cards[0];
  const subGoal = event ? current.goals[list].events[event] : undefined;
  const inFunction = event
    ? current.photos.filter((p) => p.event === event && picked.has(p.id)).length
    : 0;
  const final = current.finals[list];
  const approvalPhotos = approval ? new Map(current.photos.map((photo) => [photo.id, photo])) : null;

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

  async function saveFunctionName(functionId: WeddingFunction, name: string) {
    if (shared) {
      if (!online) throw new Error('Reconnect to change wedding functions.');
      await cloud.api.functionName(id, functionId, name);
      await cloud.update(id);
    } else await store.saveFunctionName(id, functionId, name);
  }

  async function undoPick(reopen = false) {
    if (saving.current) return;
    await run(async () => {
      const photo = await store.undo(id, list, actor);
      if (photo) {
        setResume(photo);
        if (reopen) open(photo);
        sync();
      } else setStatus('No picks to undo.');
    });
  }

  const addPhotos = (
    <Button
      label={importing ? 'Adding photos…' : '+ Add photos'}
      appearance={current.photos.length ? 'outline' : 'primary'}
      disabled={importing}
      onPress={() => void importingPhotos()}
    />
  );
  const listHeader = (
    <View style={mobile.header}>
      <View style={styles.between}>
        <View style={{ flex: 1 }}>
          <Text style={styles.h2}>{current.photos.length ? 'Your photos' : 'Add your first photos'}</Text>
        </View>
        <Button
          appearance="quiet"
          label={advanced ? 'Done' : 'Options'}
          accessibilityLabel={advanced ? 'Close album options' : 'Album options'}
          onPress={() => setAdvanced(!advanced)}
        />
      </View>
      {current.photos.length ? (
        <>
          <GoalCard
            count={picks.length}
            goal={current.goals[list].target}
            name={list === lists[0] ? undefined : list}
          />
          <View style={styles.row}>
            {reviewStart && (
              <View style={{ flex: 1 }}>
                <Button
                  appearance="primary"
                  label={reviewStart.mine === null ? 'Start swiping' : 'Review photos'}
                  onPress={() => open(reviewStart.photo.id)}
                />
              </View>
            )}
            {!shared && addPhotos}
          </View>
        </>
      ) : (
        <View style={styles.panel}>
          <Text style={styles.body}>
            {shared
              ? 'Add a folder in the browser companion.'
              : 'Choose photos from your gallery to start.'}
          </Text>
          {!shared && addPhotos}
        </View>
      )}
      {advanced && (
        <View style={styles.panel}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={mobile.chips}
          >
            {lists.map((value) => (
              <Button
                key={value}
                label={value}
                selected={list === value}
                onPress={() => {
                  setList(value);
                  setActive('');
                }}
              />
            ))}
          </ScrollView>
          <View style={styles.row}>
            <Button label="Edit goals" onPress={() => setEditing(true)} />
            <Button
              label="Wedding functions"
              disabled={!!shared && !online}
              onPress={() => setFunctionSettings(true)}
            />
            {current.votes.length > 0 && (
              <Button label="Undo last pick" onPress={() => void undoPick()} />
            )}
            {shared && <Button label="People" selected={!!person} onPress={() => setPeople(true)} />}
            {!shared && !!endpoint && (
              <Button
                label="Choose together"
                onPress={() => router.push({ pathname: '/account', params: { album: id } })}
              />
            )}
          </View>
          {!!current.photos.length && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={mobile.chips}
            >
              {(shared ? ([...filters, 'Both partners', ...sides] as ViewFilter[]) : filters).map(
                (value) => (
                  <Button
                    key={value}
                    label={value}
                    selected={filter === value}
                    onPress={() => setFilter(value)}
                  />
                ),
              )}
            </ScrollView>
          )}
          {!!subGoal && <GoalCard count={inFunction} goal={subGoal} name={currentFunction?.name} />}
          <Button
            label="Delete album"
            appearance="quiet"
            disabled={!!shared && !online}
            onPress={confirmDelete}
          />
        </View>
      )}
      {shared && (advanced || !current.photos.length) && (
        <View style={styles.row}>
          <Button
            label="Open browser companion"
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
        </View>
      )}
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
        <View style={[styles.panel, styles.between, { backgroundColor: colors.mint }]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Photographer kit</Text>
            <Text style={styles.meta}>{final.photoIds.length} approved photos</Text>
          </View>
          <Button
            label={exporting ? 'Preparing…' : 'Share kit'}
            disabled={exporting}
            onPress={exportApproved}
          />
        </View>
      )}
      {!!current.photos.length && (
        <>
          <View style={mobile.galleryToolbar}>
            <View style={{ flex: 1 }}>
              <GalleryTabs
                current={filter}
                counts={{
                  all: group.length,
                  kept: group.filter(({ photo }) => picked.has(photo.id)).length,
                  maybe: group.filter(({ mine }) => mine === 'maybe').length,
                }}
                onChange={setFilter}
              />
            </View>
            {(functionsWithPhotos.size > 1 || !!event) && (
              <Button
                label={event ? 'Function ✓' : 'Function'}
                accessibilityLabel="Filter by function"
                selected={!!event}
                onPress={() => setFunctionFilter(true)}
              />
            )}
          </View>
          {(!!person || !!event) && (
            <View style={styles.row}>
              {!!person && (
                <Button
                  label={`Clear ${matchedPerson?.name ?? 'person filter'}`}
                  appearance="quiet"
                  onPress={() => setPerson(null)}
                />
              )}
              {!!event && (
                <Button
                  label={`${currentFunction?.name ?? 'Function'} ×`}
                  accessibilityLabel="Clear function filter"
                  appearance="quiet"
                  onPress={() => setEvent('')}
                />
              )}
            </View>
          )}
        </>
      )}
    </View>
  );

  return (
    <Page>
      <Stack.Screen options={{ title: current.title }} />
      <FlatList
        key={columns}
        data={cards}
        keyExtractor={(item) => item.photo.id}
        numColumns={columns}
        style={{ flex: 1 }}
        contentContainerStyle={mobile.grid}
        ListHeaderComponent={listHeader}
        columnWrapperStyle={mobile.columns}
        initialNumToRender={15}
        maxToRenderPerBatch={21}
        ListEmptyComponent={
          current.photos.length > 0 ? (
            <View style={styles.empty}>
              <Text style={styles.body}>
                {filter === 'Shortlisted'
                  ? 'Kept photos will appear here.'
                  : filter === 'Maybe'
                    ? 'Photos marked Maybe will appear here.'
                    : 'No photos match this view.'}
              </Text>
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <GalleryPhoto
            id={item.photo.id}
            name={item.photo.filename}
            width={tileWidth}
            source={cloud.source(item.photo)}
            decision={item.mine}
            kept={picked.has(item.photo.id)}
            open={() => open(item.photo.id)}
            toggle={() => void select(item.photo.id, item.mine === 'yes' ? null : 'yes')}
          />
        )}
      />
      {picks.length > 0 && (
        <View style={mobile.footer}>
          <Button
            label={`Finish shortlist · ${picks.length}`}
            appearance={filter === 'Shortlisted' ? 'primary' : 'outline'}
            disabled={!!shared && !online}
            onPress={() => setApproval({ ids: picks, candidates: picks })}
          />
        </View>
      )}
      {functionFilter && (
        <Modal visible animationType="slide" onRequestClose={() => setFunctionFilter(false)}>
          <SafeAreaView style={styles.screen}>
            <ScrollView contentContainerStyle={styles.scroll}>
              <View style={styles.between}>
                <Text style={styles.h2}>Show photos from</Text>
                <Button label="Close" appearance="quiet" onPress={() => setFunctionFilter(false)} />
              </View>
              {[
                { id: '' as const, name: 'All functions' },
                ...functions.filter(({ id }) => functionsWithPhotos.has(id)),
              ].map((item) => (
                <Button
                  key={item.id}
                  label={item.name}
                  selected={event === item.id}
                  onPress={() => {
                    setEvent(item.id);
                    setFunctionFilter(false);
                  }}
                />
              ))}
            </ScrollView>
          </SafeAreaView>
        </Modal>
      )}
      {functionSettings && (
        <FunctionSettings
          names={functions}
          save={saveFunctionName}
          close={() => setFunctionSettings(false)}
        />
      )}
      {selected && (
        <PhotoViewer
          count={picks.length}
          goal={current.goals[list].target}
          card={selected}
          error={error}
          position={viewerIndex + 1}
          total={viewerCards.length}
          next={nextReviewCard(viewerCards, viewerIndex)}
          functions={functions}
          undo={() => void undoPick(true)}
          canUndo={current.votes.some((vote) => vote.list === list && vote.memberId === actor)}
          close={() => setActive('')}
          answer={(answer) => select(selected.photo.id, answer, true)}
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
            const next = viewerCards[viewerIndex + direction];
            if (next) open(next.photo.id);
          }}
        />
      )}
      {editing && (
        <GoalEditor
          list={list}
          goal={current.goals[list]}
          functions={functions}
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
          <SafeAreaView style={styles.screen}>
            <View style={[styles.scroll, { flex: 1 }]}>
              <Text style={styles.h2}>Approve {list}</Text>
              <Text style={styles.body}>
                {approval.ids.length} photos selected. Later picks leave this approved version intact.
              </Text>
              <Banner text={error} />
              <FlatList
                data={approval.candidates}
                keyExtractor={(x) => x}
                renderItem={({ item }) => {
                  const photo = approvalPhotos?.get(item);
                  const checked = approval.ids.includes(item);
                  return (
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityLabel={photo?.filename ?? 'Include photo'}
                      accessibilityState={{ checked }}
                      style={[styles.between, styles.panel, mobile.approvalRow]}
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
                      {photo && (
                        <Image
                          source={cloud.source(photo)}
                          contentFit="cover"
                          style={mobile.approvalPhoto}
                          accessible={false}
                        />
                      )}
                      <Text numberOfLines={2} style={[styles.body, { flex: 1 }]}>
                        {photo?.filename ?? 'Photo unavailable'}
                      </Text>
                      <View
                        style={[
                          mobile.approvalMark,
                          checked && { backgroundColor: colors.green, borderColor: colors.green },
                        ]}
                      >
                        {!!checked && (
                          <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '700' }}>✓</Text>
                        )}
                      </View>
                    </Pressable>
                  );
                }}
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
          </SafeAreaView>
        </Modal>
      )}
    </Page>
  );
}

function PhotoViewer({
  card,
  next,
  error,
  position,
  total,
  count,
  goal,
  functions,
  close,
  answer,
  change,
  move,
  undo,
  canUndo,
  removePerson,
}: {
  card: Card;
  next?: Card;
  count: number;
  goal: number;
  error: string;
  position: number;
  total: number;
  functions: FunctionName[];
  close: () => void;
  answer: (answer: Choice) => Promise<void>;
  change: (name: WeddingFunction) => void;
  move: (direction: number) => void;
  undo: () => void;
  canUndo: boolean;
  removePerson?: () => void;
}) {
  const { cloud } = useApp();
  const [details, setDetails] = useState(false);
  const name = functions.find((item) => item.id === card.photo.event)?.name;
  return (
    <Modal visible animationType="fade" onRequestClose={details ? () => setDetails(false) : close}>
      <SafeAreaView style={styles.screen}>
        <View style={mobile.review}>
          <View style={styles.between}>
            <Button label="Close" appearance="quiet" onPress={close} />
            <View style={mobile.reviewTitle}>
              <Text style={styles.title}>
                {position} of {total}
              </Text>
              <Text style={[styles.meta, count > goal && { color: colors.red }]}>
                {count} of {goal} kept
              </Text>
            </View>
            <Button label="Undo" appearance="quiet" disabled={!canUndo} onPress={undo} />
          </View>
          <ProgressBar value={position} total={total} />
          <Banner text={error} />
          <SwipePhoto
            key={card.photo.id}
            source={cloud.source(card.photo)}
            nextSource={next ? cloud.source(next.photo) : undefined}
            description={card.photo.filename}
            decision={card.mine}
            decide={answer}
          />
          <View style={styles.between}>
            <Button
              label="←"
              accessibilityLabel="Previous photo"
              disabled={position <= 1}
              appearance="quiet"
              onPress={() => move(-1)}
            />
            <View style={{ flex: 1 }}>
              <Button
                label={name ?? 'Photo details'}
                accessibilityLabel="Photo details"
                appearance="quiet"
                onPress={() => setDetails(true)}
              />
            </View>
            <Button
              label="→"
              accessibilityLabel="Next photo"
              disabled={position === total}
              appearance="quiet"
              onPress={() => move(1)}
            />
          </View>
          {details && (
            <View style={mobile.detailBackdrop}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close photo details"
                style={StyleSheet.absoluteFill}
                onPress={() => setDetails(false)}
              />
              <ScrollView style={mobile.detail} contentContainerStyle={styles.scroll}>
                <View style={styles.between}>
                  <Text style={[styles.title, { flex: 1 }]}>{card.photo.filename}</Text>
                  <Button label="Done" appearance="quiet" onPress={() => setDetails(false)} />
                </View>
                <Text style={styles.meta}>Move to a wedding function</Text>
                <View style={styles.row}>
                  {functions.map(({ id, name }) => (
                    <Button
                      key={id}
                      label={name}
                      selected={id === card.photo.event}
                      onPress={() => {
                        change(id);
                        setDetails(false);
                      }}
                    />
                  ))}
                </View>
                {removePerson && <Button label="Remove photo from this person" onPress={removePerson} />}
              </ScrollView>
            </View>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function GoalEditor({
  list,
  goal,
  functions,
  close,
  save,
}: {
  list: AlbumList;
  goal: Goal;
  functions: FunctionName[];
  close: () => void;
  save: (goal: Goal) => Promise<void>;
}) {
  const [target, setTarget] = useState(String(goal.target));
  const [events, setEvents] = useState(() =>
    Object.fromEntries(
      functions.map(({ id: value }) => [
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
      for (const { id } of functions) if (events[id]?.trim()) sub[id] = parseGoal(events[id]);
      await save({ target: parseGoal(target), events: sub });
    } catch (error) {
      setError(problemText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.screen}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.h2}>Goals for {list}</Text>
          <Field label="Photo goal" value={target} onChangeText={setTarget} keyboardType="number-pad" />
          {functions.map(({ id: value, name }) => (
            <Field
              label={name}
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
      </SafeAreaView>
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
  header: { gap: 12, paddingBottom: 9 },
  galleryToolbar: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  grid: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16, gap: 5 },
  columns: { gap: 5 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footer: {
    backgroundColor: colors.paper,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  review: { flex: 1, paddingHorizontal: 14, paddingTop: 5, paddingBottom: 5, gap: 10 },
  reviewTitle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  detailBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#271F2650',
    justifyContent: 'flex-end',
  },
  detail: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    flexGrow: 0,
    maxHeight: '65%',
  },
  approvalRow: { padding: 7, marginBottom: 7 },
  approvalPhoto: { width: 55, height: 62, borderRadius: 9, backgroundColor: colors.rose },
  approvalMark: {
    width: 25,
    height: 25,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 6,
  },
  face: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.rose },
});
