import { AppState, SafeAreaView } from 'react-native';
import { Stack } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { session, subscribe } from '../services/sqlite';
import { finishLogout } from '../services/backend';
import SettingsScreen from './settings';
import { requestNotificationPermission } from '../services/reminders';

export default function RootLayout() {
  const current = useSyncExternalStore(subscribe, session, session);
  useEffect(() => {
    const retry = () => { void finishLogout()?.catch(() => undefined); };
    retry();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') retry(); });
    void requestNotificationPermission();
    return () => listener.remove();
  }, []);

  if (!current.db) return <SafeAreaView style={{flex:1}}><SettingsScreen /></SafeAreaView>;
  return <Stack key={current.revision} screenOptions={{ headerStyle: { backgroundColor: '#FAFAF5' } }} />;
}
