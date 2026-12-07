import { useEffect, useState, useSyncExternalStore } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { parseGoal } from '../../shared/domain.ts';
import { problemText, useApp } from '../mobile/state.tsx';
import type { AlbumRecord } from '../mobile/store.ts';
import { Banner, Button, Field, Page, styles } from '../mobile/ui.tsx';

import { Practice } from '../mobile/Practice.tsx';
import { endpoint } from '../mobile/cloud.ts';

export default function Home() {
  const { store, account, cloud, online } = useApp();
  const version = useSyncExternalStore(store.listen, store.revision);
  const [albums, setAlbums] = useState<AlbumRecord[]>([]);
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('150');
  const [mode, setMode] = useState<'local' | 'shared'>('local');
  const [creating, setCreating] = useState(false);
  const [practice, setPractice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void store
      .records(account?.member.id)
      .then(setAlbums)
      .catch((e) => setError(problemText(e)));
  }, [account, store, version]);

  async function create() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const id = await store.create(title.trim() || 'Our wedding', parseGoal(goal));
      setTitle('');
      setCreating(false);
      if (mode === 'shared') router.push({ pathname: '/account', params: { album: id } });
      else router.push({ pathname: '/album/[id]', params: { id } });
    } catch (error) {
      setError(problemText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
        {!creating && (
          <>
            <Text style={styles.h1}>{albums.length ? 'Your albums' : 'Your wedding shortlist'}</Text>
            {!albums.length && (
              <Text style={styles.body}>
                Add your wedding photos, then swipe to choose your favourites.
              </Text>
            )}
            <Button label="New album" appearance="primary" onPress={() => setCreating(true)} />
            <Button label="Try a 3-photo demo" appearance="quiet" onPress={() => setPractice(true)} />
          </>
        )}
        {creating && (
          <View style={styles.panel}>
            <Text style={styles.h2}>Create an album</Text>
            <Field
              label="Wedding name"
              placeholder="Our wedding"
              value={title}
              onChangeText={setTitle}
              maxLength={80}
            />
            <Field
              label="Photo goal"
              value={goal}
              onChangeText={setGoal}
              keyboardType="number-pad"
              maxLength={6}
            />
            {endpoint ? (
              <View style={styles.row}>
                <Button
                  label="On this phone · Free"
                  selected={mode === 'local'}
                  onPress={() => setMode('local')}
                />
                <Button
                  label="Choose together · Paid"
                  selected={mode === 'shared'}
                  onPress={() => setMode('shared')}
                />
              </View>
            ) : (
              <Text style={styles.meta}>Saved on this phone · Free</Text>
            )}
            <Button
              appearance="primary"
              label={busy ? 'Creating…' : 'Create album'}
              disabled={busy}
              onPress={() => void create()}
            />
            <Button label="Cancel" appearance="quiet" onPress={() => setCreating(false)} />
          </View>
        )}
        <Banner text={error} />
        {!creating && !!endpoint && (
          <Button
            label={account ? 'Account' : 'Shared sign-in'}
            appearance="quiet"
            onPress={() => router.push('/account')}
          />
        )}
        {account && (
          <Button
            label={online ? 'Refresh shared albums' : 'Shared albums are offline'}
            disabled={!online}
            onPress={() => void cloud.pullAlbums().catch((e) => setError(problemText(e)))}
          />
        )}
        {!creating &&
          albums.map((album) => (
            <View key={album.id} style={[styles.panel, styles.between]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{album.title}</Text>
                <Text style={styles.meta}>
                  {album.mode === 'local' ? 'On this phone' : 'Choose together'}
                </Text>
              </View>
              <Button
                label="Open"
                onPress={() => router.push({ pathname: '/album/[id]', params: { id: album.id } })}
              />
            </View>
          ))}
      </ScrollView>
      {practice && (
        <Practice
          close={() => setPractice(false)}
          create={() => {
            setPractice(false);
            setCreating(true);
          }}
        />
      )}
    </Page>
  );
}
