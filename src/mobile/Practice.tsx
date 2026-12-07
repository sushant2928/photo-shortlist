import { useState } from 'react';
import { Modal, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Choice } from '../../shared/domain.ts';
import photos from '../media/practice-photos.json';
import { SwipePhoto } from './SwipePhoto.tsx';
import { Button, ProgressBar, styles } from './ui.tsx';

export function Practice({ close, create }: { close: () => void; create: () => void }) {
  const [choices, setChoices] = useState<Choice[]>([]);
  const i = choices.length;
  const kept = choices.filter((choice) => choice === 'yes').length;
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.screen}>
        <View style={[styles.scroll, { flex: 1 }]}>
          <View style={styles.between}>
            <Text style={styles.h2}>Practice album</Text>
            <Button label="Close" appearance="quiet" onPress={close} />
          </View>
          {i < photos.length ? (
            <>
              <View style={styles.between}>
                <Text style={styles.meta}>
                  Sample {i + 1} of {photos.length}
                </Text>
                <Text style={styles.meta}>{kept} kept</Text>
              </View>
              <ProgressBar value={i + 1} total={photos.length} />
              <Text style={styles.title}>
                {
                  [
                    'Try swiping right to keep this photo.',
                    'Try swiping left to skip this photo.',
                    'Try swiping up to decide later.',
                  ][i]
                }
              </Text>
              <SwipePhoto
                key={i}
                source={photos[i]}
                nextSource={photos[i + 1]}
                description={['Mehendi and marigolds', 'Wedding ceremony', 'Flowers at the reception'][i]}
                decide={(choice) =>
                  setChoices((before) => (before.length === i ? [...before, choice] : before))
                }
              />
            </>
          ) : (
            <>
              <Text style={styles.h1}>Your shortlist is ready</Text>
              <Text style={styles.body}>
                You kept {kept} of 3 practice photos. In your album, review your picks and share the final
                list with your photographer.
              </Text>
              <Button label="Create my album" appearance="primary" onPress={create} />
              <Button label="Practice again" onPress={() => setChoices([])} />
            </>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}
