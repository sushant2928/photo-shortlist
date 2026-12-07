import { useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { FunctionName, WeddingFunction } from '../../shared/domain.ts';
import { problemText } from './state.tsx';
import { Banner, Button, Field, styles } from './ui.tsx';

export function FunctionSettings({
  names,
  close,
  save,
}: {
  names: FunctionName[];
  close: () => void;
  save: (id: WeddingFunction, name: string) => Promise<void>;
}) {
  const [form, setForm] = useState<{ id: WeddingFunction; name: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const editing = names.some((item) => item.id === form?.id);

  async function submit() {
    if (!form || busy) return;
    setBusy(true);
    setError('');
    try {
      await save(form.id, form.name);
      setForm(null);
    } catch (failure) {
      setError(problemText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={busy ? undefined : close}>
      <SafeAreaView style={styles.screen}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
          <View style={styles.between}>
            <Text style={styles.h2}>Wedding functions</Text>
            <Button label="Done" appearance="quiet" disabled={busy} onPress={close} />
          </View>
          {form ? (
            <View style={styles.panel}>
              <Text style={styles.title}>{editing ? 'Rename function' : 'Add a function'}</Text>
              <Field
                label="Function name"
                autoFocus
                value={form.name}
                maxLength={60}
                placeholder="Engagement"
                onChangeText={(name) => setForm({ ...form, name })}
                onSubmitEditing={() => void submit()}
              />
              <Banner text={error} />
              <Button
                label={busy ? 'Saving…' : 'Save function'}
                appearance="primary"
                disabled={busy || !form.name.trim()}
                onPress={() => void submit()}
              />
              <Button label="Cancel" appearance="quiet" disabled={busy} onPress={() => setForm(null)} />
            </View>
          ) : (
            <>
              <Button
                label="+ Add function"
                appearance="primary"
                onPress={() => {
                  setError('');
                  setForm({ id: `custom-${randomUUID()}`, name: '' });
                }}
              />
              {names.map((item) => (
                <View style={[styles.panel, styles.between]} key={item.id}>
                  <Text style={[styles.title, { flex: 1 }]}>{item.name}</Text>
                  <Button
                    label="Rename"
                    accessibilityLabel={`Rename ${item.name}`}
                    appearance="quiet"
                    onPress={() => {
                      setError('');
                      setForm(item);
                    }}
                  />
                </View>
              ))}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
