import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Card, Overline, Pill, Screen } from '../components/ui';
import { Colors, Space, Type, themeStyles, useTheme } from '../theme';
import { safeErrorMessage } from '../services/safeError';
import {
  getBluetoothReceiverState,
  retryBluetoothReceiver,
  subscribeBluetoothReceiver,
} from '../services/bluetooth/bluetoothReceiver';

export default function BluetoothScreen() {
  useTheme();
  const router = useRouter();
  const [receiver, setReceiver] = useState(getBluetoothReceiverState);
  const [error, setError] = useState('');

  useEffect(() => subscribeBluetoothReceiver(setReceiver), []);

  async function retryListening() {
    if (receiver.status === 'starting' || receiver.status === 'listening') return;
    setError('');
    try {
      await retryBluetoothReceiver();
    } catch (listenError) {
      setError(safeErrorMessage(listenError));
    }
  }

  const status = receiver.status;
  return (
    <Screen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Overline>Offline communication</Overline>
        <Text style={styles.title}>Receive a nearby SOS</Text>
        <Text style={styles.body}>RESQORA starts Bluetooth SOS listening automatically after you sign in. On Android, a persistent notification keeps the receiver available while the app is in the background or the screen is locked. Bluetooth delivery is not internet delivery.</Text>
        <Card style={styles.checklist}>
          <Text style={styles.checklistTitle}>What is required</Text>
          <View style={styles.check}><Pill label="Ready" tone="safe" icon="checkmark-circle" /><Text style={styles.checkText}>Bluetooth and nearby-device permissions</Text></View>
          <View style={styles.check}><Pill label="Android 11 or earlier" tone="info" icon="location" /><Text style={styles.checkText}>The sending phone may need location permission for BLE discovery</Text></View>
          <View style={styles.check}><Pill label="Best range" tone="neutral" icon="phone-portrait" /><Text style={styles.checkText}>Keep phones within about 10 metres</Text></View>
          <View style={styles.check}><Pill label="Internet relay" tone="info" icon="cloud" /><Text style={styles.checkText}>This phone automatically relays a received SOS when it has internet access</Text></View>
        </Card>
        <Card style={styles.status}>
          <View style={styles.row}><Text style={styles.label}>Bluetooth status</Text><Pill label={status} tone={status === 'listening' ? 'safe' : status === 'failed' ? 'danger' : 'info'} /></View>
          {status === 'listening' ? <Text style={styles.body}>Listening automatically. Received SOS packets are saved on this phone before forwarding.</Text> : null}
          {receiver.error || error ? <Text style={styles.error}>{error || receiver.error}</Text> : null}
        </Card>
        {status !== 'listening' ? <Button label={status === 'starting' ? 'Starting Bluetooth…' : 'Retry Bluetooth setup'} icon="bluetooth" onPress={retryListening} loading={status === 'starting'} /> : null}
        <Button label="Create offline SOS" icon="warning" onPress={() => router.push('/offline-sos')} variant="outline" tone="danger" style={styles.secondary} />
        <Text style={styles.note}>Both phones need a RESQORA custom Android build, Bluetooth enabled, and nearby-device permission. Battery saver or force-stopping RESQORA may interrupt background listening.</Text>
      </ScrollView>
    </Screen>
  );
}

const styles = themeStyles(StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: Space.xl, gap: Space.lg },
  title: { ...Type.title, color: Colors.text, marginTop: Space.sm },
  body: { ...Type.body, color: Colors.muted, lineHeight: 22 },
  status: { gap: Space.sm },
  checklist: { gap: Space.sm },
  checklistTitle: { ...Type.heading, color: Colors.text, marginBottom: Space.xs },
  check: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  checkText: { ...Type.caption, color: Colors.muted, flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.md },
  label: { ...Type.label, color: Colors.text },
  error: { color: Colors.danger, ...Type.caption },
  note: { ...Type.caption, color: Colors.subtle, lineHeight: 18 },
  secondary: { marginTop: Space.sm },
}));
