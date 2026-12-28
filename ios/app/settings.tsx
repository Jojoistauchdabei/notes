import { Alert, ScrollView, Text, TextInput, View, Switch, Button } from 'react-native';
import { useEffect, useState } from 'react';
import { API_URL, connectDevice, logout, currentAccount, requestAccountDeletion } from '../services/backend';
import { session } from '../services/sqlite';
import { syncNow } from '../services/sync';
import { requestNotificationPermission, registerPushToken, getAllScheduledReminders } from '../services/reminders';

export default function SettingsScreen() {
  const current = session();
  const [code,setCode]=useState('');
  const [syncMsg, setSyncMsg] = useState<string>('');
  const [pushGranted, setPushGranted] = useState<boolean | null>(null);
  const [scheduledCount, setScheduledCount] = useState(0);

  useEffect(() => {
    void requestNotificationPermission().then((ok) => setPushGranted(ok));
    void getAllScheduledReminders().then((items) => setScheduledCount(items.length));
  }, []);

  const confirmDeletion = async () => {
    try {
      const {user} = await currentAccount();
      Alert.alert('Kontolöschung beantragen',
        `Die Löschung des Federwerk-Kontos ${user.email} und der zugehörigen Serverdaten beantragen? Die Anfrage löscht noch keine Daten.`, [
          {text:'Abbrechen', style:'cancel'},
          {text:'Anfrage senden', style:'destructive', onPress:async () => {
            try {
              if (current !== session()) return;
              await requestAccountDeletion(user.id);
              Alert.alert('Löschanfrage eingegangen', 'Dein Konto ist noch aktiv.');
            } catch { Alert.alert('Löschanfrage nicht bestätigt', 'Bitte Kopplung und Verbindung prüfen.'); }
          }}
        ]);
    } catch { Alert.alert('Konto nicht erreichbar', 'Bitte Kopplung und Verbindung prüfen.'); }
  };

  const doSync = async () => {
    const result = await syncNow();
    setSyncMsg(result.ok ? `Synchronisiert: ${result.uploaded} hochgeladen` : `Fehler: ${result.error ?? 'unbekannt'}`);
  };

  return (
    <ScrollView style={{ padding: 16 }}>
      <Text style={{ fontSize: 28, fontWeight: '800', marginBottom: 12 }}>Einstellungen</Text>

      <Text style={{ fontWeight: '600', marginTop: 12 }}>Backend</Text>
      <TextInput
        style={{ padding: 10, backgroundColor: '#FAFAF5', borderRadius: 8, borderColor: '#D6D3D2', borderWidth: 1, marginTop: 4 }}
        value={code} secureTextEntry
        onChangeText={setCode}
        autoCapitalize="none"
        placeholder="Einmalcode aus Einstellungen → Konto"
      />
      <Button title="iPad koppeln" onPress={async()=>{
        try { await connectDevice(code);setCode('');setSyncMsg('iPad verbunden.'); }
        catch(e){setSyncMsg(String(e));}
      }} />
      <Text style={{ color: '#7A7A7A', fontSize: 12, marginTop: 4 }}>{API_URL}</Text>
      {current.owner ? <>
        <Button title="Abmelden" onPress={() => void logout()} />
        <Button title="Kontolöschung beantragen" onPress={confirmDeletion} />
      </> : <Text>Bitte koppeln, um auf dein Konto zuzugreifen.</Text>}

      {syncMsg && <Text style={{ color: '#7A7A7A', marginTop: 4 }}>{syncMsg}</Text>}
      {current.db && <>
        <Text style={{ fontWeight: '600', marginTop: 16 }}>Offline-Sync</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: 8 }}>
          <Switch value={Boolean(syncMsg)} onValueChange={() => undefined} />
          <Text>Lokale Notizen synchronisieren (SQLite + Sync-Queue)</Text>
        </View>
        <Button title="Jetzt synchronisieren" onPress={doSync} />

        <Text style={{ fontWeight: '600', marginTop: 16 }}>Push-Benachrichtigungen</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Switch value={pushGranted ?? false} onValueChange={() => undefined} />
          <Text>Benachrichtigungen erlaubt: {String(pushGranted ?? '?')}</Text>
        </View>
        <Button title="Push-Token beim Backend registrieren" onPress={registerPushToken} />
        <Text style={{ color: '#7A7A7A', fontSize: 12, marginTop: 4 }}>Geplante Erinnerungen: {scheduledCount}</Text>
      </>}
    </ScrollView>
  );
}
