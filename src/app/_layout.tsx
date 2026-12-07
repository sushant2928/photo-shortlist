import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppStateProvider } from '../mobile/state.tsx';
import { colors } from '../mobile/ui.tsx';

export default function Layout() {
  return (
    <SafeAreaProvider>
      <AppStateProvider>
        <StatusBar style="dark" />
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: colors.paper },
            headerTintColor: colors.accent,
            headerShadowVisible: false,
            contentStyle: { backgroundColor: colors.paper },
          }}
        >
          <Stack.Screen name="index" options={{ title: 'Wedding Shortlist' }} />
          <Stack.Screen name="album/[id]" options={{ title: 'Photo selection' }} />
          <Stack.Screen name="account" options={{ title: 'Choose together' }} />
        </Stack>
      </AppStateProvider>
    </SafeAreaProvider>
  );
}
