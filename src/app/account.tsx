import { useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import Purchases, { PRODUCT_CATEGORY } from 'react-native-purchases';
import type { Offer, Summary } from '../../shared/api.ts';
import { endpoint } from '../mobile/cloud.ts';
import { problemText, useAlbum, useApp } from '../mobile/state.tsx';
import { Banner, Button, Field, Page, styles } from '../mobile/ui.tsx';

const publicKey =
  Platform.OS === 'ios'
    ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY
    : process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY;
const product = process.env.EXPO_PUBLIC_STORE_PRODUCT_ID || 'wedding_album';

export default function Account() {
  const params = useLocalSearchParams<{ album?: string }>();
  const albumId = typeof params.album === 'string' ? params.album : '';
  const { album } = useAlbum(albumId);
  const { cloud, account, online, signIn, signOut } = useApp();
  const [newAccount, setNewAccount] = useState(false);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offer, setOffer] = useState<Offer>();
  const [storePrice, setStorePrice] = useState('');
  const [draft, setDraft] = useState<Summary>();
  const receiptKey = 'wedding-receipt-' + albumId;
  useEffect(() => {
    if (endpoint)
      void cloud.api
        .offer()
        .then(setOffer)
        .catch((e) => setError(problemText(e)));
  }, [cloud]);

  useEffect(() => {
    if (!account || !publicKey || !albumId) return;
    let current = true;
    void (async () => {
      if (!(await Purchases.isConfigured()))
        Purchases.configure({ apiKey: publicKey, appUserID: account.member.id });
      else if ((await Purchases.getAppUserID()) !== account.member.id)
        await Purchases.logIn(account.member.id);
      const [item] = await Purchases.getProducts([product], PRODUCT_CATEGORY.NON_SUBSCRIPTION);
      if (current) setStorePrice(item?.priceString || '');
    })().catch((e) => {
      if (current) setError(problemText(e));
    });
    return () => {
      current = false;
    };
  }, [account, albumId]);

  async function action(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error) {
      setError(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  async function activate(row: Summary) {
    if (!row.paid) {
      setDraft(row);
      return;
    }
    await cloud.update(row.id);
    router.replace({ pathname: '/album/[id]', params: { id: row.id } });
  }

  async function storePurchase() {
    if (!album) return;
    const row = draft || (await cloud.openDraft(album));
    if (row.paid) {
      await activate(row);
      return;
    }
    const retry = await SecureStore.getItemAsync(receiptKey);
    let details;
    if (retry) details = JSON.parse(retry);
    else {
      const [item] = await Purchases.getProducts([product], PRODUCT_CATEGORY.NON_SUBSCRIPTION);
      if (!item) throw new Error('The store product is unavailable.');
      const purchase = await Purchases.purchaseStoreProduct(item);
      details = {
        kind: 'store',
        product: purchase.productIdentifier,
        transaction: purchase.transaction.transactionIdentifier,
      };
      await SecureStore.setItemAsync(receiptKey, JSON.stringify(details));
    }
    const paid = await cloud.api.confirmPayment(row.id, details);
    await SecureStore.deleteItemAsync(receiptKey);
    await activate(paid);
  }
  const expiry = new Date();
  const today = expiry.getDate();
  expiry.setDate(1);
  expiry.setMonth(expiry.getMonth() + (offer?.months ?? 6));
  expiry.setDate(Math.min(today, new Date(expiry.getFullYear(), expiry.getMonth() + 1, 0).getDate()));

  return (
    <Page>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
        <Text style={styles.h1}>{account ? 'Shared access' : 'Choose together'}</Text>
        {!endpoint && (
          <View style={styles.panel}>
            <Text style={styles.body}>
              Connect this build to the wedding service to sign in and share an album.
            </Text>
          </View>
        )}
        {account ? (
          <View style={styles.panel}>
            <Text style={styles.title}>{account.member.name}</Text>
            <Button label="Sign out" onPress={() => void action(signOut)} />
          </View>
        ) : (
          <View style={styles.panel}>
            <Text style={styles.h2}>
              {newAccount ? 'Create organiser account' : 'Organiser sign-in'}
            </Text>
            {newAccount && (
              <Field label="Your name" value={name} onChangeText={setName} maxLength={60} />
            )}
            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
            />
            <Field
              label="Password"
              secureTextEntry
              value={password}
              onChangeText={setPassword}
              autoCapitalize="none"
            />
            <Button
              appearance="primary"
              disabled={!online || !endpoint || busy}
              label={newAccount ? 'Create account' : 'Sign in'}
              onPress={() =>
                void action(async () => {
                  await signIn(email, password, name, newAccount);
                  setPassword('');
                })
              }
            />
            <Button
              appearance="quiet"
              label={newAccount ? 'Use an existing account' : 'Create an account'}
              onPress={() => setNewAccount(!newAccount)}
            />
          </View>
        )}
        {account && album && (
          <View style={styles.panel}>
            <Text style={styles.h2}>{album.title}</Text>
            <Text style={styles.body}>
              One purchase includes {offer?.photoLimit.toLocaleString() ?? '3,000'} photos and{' '}
              {offer?.months ?? 6} months of preview hosting.
            </Text>
            <Text style={styles.meta}>
              Saved face data expires {expiry.toLocaleDateString(undefined, { dateStyle: 'long' })} if
              you activate today.
            </Text>
            {!!storePrice && (
              <Button
                label={'Buy in the app · ' + storePrice}
                appearance="primary"
                disabled={busy || !online}
                onPress={() => void action(storePurchase)}
              />
            )}
            <Button
              label="Open laptop companion"
              disabled={!endpoint || busy || !online}
              onPress={() =>
                void action(async () => {
                  const row = await cloud.openDraft(album);
                  setDraft(row);
                  await Linking.openURL(endpoint + '/album/' + row.id);
                })
              }
            />
            <Button
              label="Check shared activation"
              disabled={busy || !online}
              onPress={() =>
                void action(async () => {
                  const row = await cloud.openDraft(album);
                  if (!row.paid) throw new Error('This wedding is awaiting checkout.');
                  await activate(row);
                })
              }
            />
            {__DEV__ && offer?.testCheckout && (
              <Button
                label="Activate test album"
                disabled={busy || !online}
                onPress={() =>
                  void action(async () => {
                    const row = await cloud.openDraft(album);
                    await activate(await cloud.api.testPurchase(row.id));
                  })
                }
              />
            )}
          </View>
        )}
        {account && <Button label="Back to albums" onPress={() => router.replace('/')} />}
        <Banner text={error} />
      </ScrollView>
    </Page>
  );
}
