import { useRouter } from 'expo-router';
import { Button, ScrollView, Text, View } from 'react-native';
import { useEffect, useState } from 'react';
import { importCraftFile, formatSize, craftKindLabel } from '../services/craftImport';
import { listCraftImports, query, session } from '../services/sqlite';
import { syncNow } from '../services/sync';
import type { CraftImport, PbNote } from '../services/types';
import { formatDateTime } from '../utils/ui';

export default function HomeScreen() {
  const router = useRouter();
  const [notes, setNotes] = useState<PbNote[]>([]);
  const [craftImports, setCraftImports] = useState<CraftImport[]>([]);
  const [craftMsg, setCraftMsg] = useState<string | null>(null);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const load = async () => {
    const expected = session();
    try {
      const notes = await query<PbNote>(
        'SELECT id, title, created, updated FROM notes WHERE deleted = 0 ORDER BY created DESC LIMIT 50',
      );
      const imports = await listCraftImports();
      if (expected !== session()) return;
      setNotes(notes);
      setCraftImports(imports);
    } catch (error) {
      if (expected === session()) setSyncMsg(String(error));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSync = async () => {
    const result = await syncNow();
    if (result.ok) void load();
    setSyncMsg(result.ok ? `Synchronisiert (${result.uploaded} hochgeladen)` : `Fehler: ${result.error}`);
  };

  const handleImport = async () => {
    setCraftMsg(null);
    const result = await importCraftFile();
    setCraftMsg(result.ok ? `Importiert: ${result.title} (${craftKindLabel(result.kind ?? '')}, ${formatSize(result.size ?? 0)})` : `Fehler: ${result.error}`);
    void load();
  };

  return (
    <View style={{ flex: 1, padding: 16 }}>
      <Text style={{ fontSize: 28, fontWeight: '800', marginBottom: 12 }}>Federwerk</Text>
      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <Button title="Neues Blatt" onPress={() => router.push('/pencil')} />
        <Button title="Import" onPress={handleImport} />
        <Button title="📚 Lernen" onPress={() => router.push('/learn')} />
        <Button title="Sync" onPress={handleSync} />
        <Button title="Einstellungen" onPress={() => router.push('/settings')} />
      </View>
      {craftMsg && (
        <Text style={{ color: '#7A7A7A', marginBottom: 8 }}>{craftMsg}</Text>
      )}
      <Text style={{ fontWeight: '600', marginBottom: 8 }}>Importierte Craft-Dateien</Text>
      <ScrollView>
        {craftImports.length === 0 ? (
          <Text style={{ color: '#7A7A7A', marginBottom: 16 }}>Keine Craft-Dateien importiert.</Text>
        ) : (
          craftImports.map((item) => (
            <View key={item.id} style={{ padding: 12, marginVertical: 4, backgroundColor: '#FAFAF5', borderRadius: 12 }}>
              <Text style={{ fontWeight: '600' }}>{item.title}</Text>
              <Text style={{ color: '#7A7A7A', fontSize: 12 }}>{craftKindLabel(item.kind)} · {formatSize(item.size)} · {formatDateTime(item.created)}</Text>
            </View>
          ))
        )}
        {craftImports.length > 0 && notes.length > 0 && (
          <Text style={{ fontSize: 12, color: '#7A7A7A', marginVertical: 8 }}>── Notizen ──</Text>
        )}
        {syncMsg && (
          <Text style={{ color: '#B91C1C', marginBottom: 8 }}>{syncMsg}</Text>
        )}
        {notes.length === 0 && craftImports.length === 0 ? (
          <Text style={{ color: '#7A7A7A' }}>Keine lokalen Notizen.</Text>
        ) : (
          notes.map((note) => (
            <View key={note.id} style={{ padding: 12, marginVertical: 4, backgroundColor: '#FAFAF5', borderRadius: 12 }}>
              <Text style={{ fontWeight: '600' }}>{note.title}</Text>
              <Text style={{ color: '#7A7A7A', fontSize: 12 }}>{formatDateTime(note.created)}</Text>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}
