import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Button, Card, Overline, Pill, Screen } from '../components/ui';
import { Colors, Space, Type, themeStyles, useTheme } from '../theme';
import { safeErrorMessage } from '../services/safeError';
import { getOfflineEvent } from '../services/bluetooth/localSosStore';
import { forwardBluetoothSOS } from '../services/gatewayService';

export default function IncomingBluetoothSOSScreen() {
  useTheme();
  const { eventId } = useLocalSearchParams();
  const router = useRouter();
  const [event, setEvent] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = () => getOfflineEvent(eventId)
      .then((latest) => { if (active) setEvent(latest); })
      .catch((loadError) => { if (active) setError(safeErrorMessage(loadError)); });
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => { active = false; clearInterval(timer); };
  }, [eventId]);

  async function forward() {
    if (!event || busy || event.forwardStatus === 'accepted' || event.forwardStatus === 'expired') return;
    setBusy(true);
    setError('');
    try {
      setEvent(await forwardBluetoothSOS(event));
    } catch (forwardError) {
      setError(safeErrorMessage(forwardError));
      setEvent(await getOfflineEvent(eventId));
    } finally {
      setBusy(false);
    }
  }

  const packet = event?.packet;
  return (
    <Screen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Overline style={{ color: Colors.danger }}>Incoming offline SOS</Overline>
        {packet ? <>
          <Pill label="Received via Bluetooth" tone="info" icon="bluetooth" />
          <Card style={styles.card}>
            <Text style={styles.heading}>{packet.originSenderName || 'RESQORA user'}</Text>
            <Text style={styles.body}>SOS ID: {packet.sosId}</Text>
            <Text style={styles.body}>Original location: {packet.originalLatitude.toFixed(6)}, {packet.originalLongitude.toFixed(6)}</Text>
            {packet.locationAccuracyMeters != null ? <Text style={styles.body}>Accuracy: {Math.round(packet.locationAccuracyMeters)} m</Text> : null}
            <Text style={styles.body}>Message: {packet.message || 'No message'}</Text>
          </Card>
          <Pill label={event.forwardStatus === 'accepted' ? 'Relayed to RESQORA' : event.forwardStatus === 'uploading' ? 'Relaying to RESQORA' : event.forwardStatus === 'retry_available' ? 'Relay failed — will retry automatically' : event.forwardStatus === 'expired' ? 'Expired — not relayed' : 'Saved — relaying automatically'} tone={event.forwardStatus === 'accepted' ? 'safe' : event.forwardStatus === 'retry_available' || event.forwardStatus === 'expired' ? 'danger' : 'warn'} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {event.forwardStatus === 'retry_available' ? <Button label="Retry relay now" icon="cloud-upload" onPress={forward} loading={busy} /> : null}
          <Text style={styles.note}>The SOS is saved on this phone first. RESQORA retries internet forwarding automatically when the connection is available. The original sender and coordinates are preserved; this phone is recorded separately as the gateway.</Text>
        </> : <Text style={styles.error}>{error || 'Loading incoming SOS…'}</Text>}
        <Button label="Close" onPress={() => router.back()} variant="outline" />
      </ScrollView>
    </Screen>
  );
}

const styles = themeStyles(StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: Space.xl, gap: Space.lg },
  card: { gap: Space.sm },
  heading: { ...Type.title, color: Colors.text },
  body: { ...Type.body, color: Colors.muted, lineHeight: 22 },
  note: { ...Type.caption, color: Colors.subtle, lineHeight: 18 },
  error: { color: Colors.danger, ...Type.caption },
}));
