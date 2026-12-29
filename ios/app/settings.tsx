import { ScrollView, Text, TextInput, View, Switch, Button } from 'react-native';
import { useEffect, useState } from 'react';
import { API_URL, connectDevice } from '../services/backend';
import { syncNow } from '../services/sync';
import { requestNotificationPermission, registerPushToken } from '../services/reminders';

export default function SettingsScreen() {
  const [code,setCode]=useState('');
  const [syncMsg, setSyncMsg] = useState<string>('');
  const [pushGranted, setPushGranted] = useState<boolean | null>(null);

  useEffect(() => {
    void requestNotificationPermission().then((ok) => setPushGranted(ok));
  }, []);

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

      <Text style={{ fontWeight: '600', marginTop: 16 }}>Offline-Sync</Text>
      <Text style={{ marginTop: 4 }}>Lokale Notizen synchronisieren (SQLite + Sync-Queue)</Text>
      <Button title="Jetzt synchronisieren" onPress={doSync} />
      {syncMsg && <Text style={{ color: '#7A7A7A', fontSize: 12, marginTop: 4 }}>{syncMsg}</Text>}

      <Text style={{ fontWeight: '600', marginTop: 16 }}>Push-Benachrichtigungen</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Switch value={pushGranted ?? false} onValueChange={() => undefined} />
        <Text>Benachrichtigungen erlaubt: {String(pushGranted ?? '?')}</Text>
      </View>
      <Button title="Push-Token beim Backend registrieren" onPress={registerPushToken} />
    </ScrollView>
  );
}
