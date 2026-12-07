import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ActivityIndicator, AppState, Text, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import { Api } from '../../shared/api.ts';
import type { Album } from '../../shared/domain.ts';
import { endpoint, MobileCloud, type MobileAccount } from './cloud.ts';
import { MobileStore } from './store.ts';

let instance: Promise<MobileStore> | undefined;
function openStore() {
  instance ??= SQLite.openDatabaseAsync('wedding-shortlist.db')
    .then(async (db) => {
      const store = new MobileStore(db, Crypto.randomUUID);
      await store.init();
      return store;
    })
    .catch((error) => {
      instance = undefined;
      throw error;
    });
  return instance;
}

type ContextData = {
  store: MobileStore;
  cloud: MobileCloud;
  account: MobileAccount | null;
  online: boolean;
  signIn: (email: string, password: string, name: string, create: boolean) => Promise<void>;
  signOut: () => Promise<void>;
};
const Context = createContext<ContextData | undefined>(undefined);
const accountKey = 'wedding-organiser-session';

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<MobileStore>();
  const [account, setAccount] = useState<MobileAccount | null>(null);
  const [online, setOnline] = useState(true);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    void Promise.all([openStore(), SecureStore.getItemAsync(accountKey).catch(() => null)])
      .then(([local, cached]) => {
        if (cached) setAccount(JSON.parse(cached));
        setStore(local);
      })
      .catch((error) => setProblem(problemText(error)));
    return NetInfo.addEventListener((network) =>
      setOnline(network.isConnected !== false && network.isInternetReachable !== false),
    );
  }, []);
  const cloud = useMemo(() => (store ? new MobileCloud(store, account) : null), [account, store]);

  const signIn = useCallback(async (email: string, password: string, name: string, create: boolean) => {
    if (!endpoint) throw new Error('Set the shared service address in this build to sign in.');
    const data = await new Api(endpoint).auth(email, password, name, create, true);
    if (!data.token) throw new Error('The service did not return a phone session.');
    const session = { member: data.member, token: data.token };
    await SecureStore.setItemAsync(accountKey, JSON.stringify(session));
    setAccount(session);
  }, []);

  const signOut = useCallback(async () => {
    await cloud?.api.logout().catch(() => {});
    await SecureStore.deleteItemAsync(accountKey);
    setAccount(null);
  }, [cloud]);

  useEffect(() => {
    if (!cloud || !account || !online) return;
    const update = () => void cloud.pullAlbums().catch(() => {});
    update();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') update();
    });
    return () => subscription.remove();
  }, [cloud, account, online]);

  if (!store || !cloud)
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        {problem ? (
          <Text>{problem}</Text>
        ) : (
          <ActivityIndicator color="#873d50" accessibilityLabel="Opening albums" />
        )}
      </View>
    );
  return (
    <Context.Provider value={{ store, cloud, account, online, signIn, signOut }}>
      {children}
    </Context.Provider>
  );
}

export function useApp() {
  return useContext(Context)!;
}

export function useAlbum(id: string) {
  const { store, account } = useApp();
  const revision = useSyncExternalStore(store.listen, store.revision);
  const [album, setAlbum] = useState<Album | null | undefined>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void store
      .album(id)
      .then((value) => {
        if (live)
          setAlbum(value?.mode === 'shared' && value.ownerId !== account?.member.id ? null : value);
      })
      .catch((e) => {
        if (live) setError(problemText(e));
      });
    return () => {
      live = false;
    };
  }, [store, id, revision, account]);
  return { album, error };
}

export function problemText(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}
