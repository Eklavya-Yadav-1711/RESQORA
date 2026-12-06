import React, { useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import * as Location from 'expo-location';
import { Button, Card, Field, KeyboardAwareScrollView, Overline, Pill, Screen } from '../components/ui';
import { Colors, Space, Type, themeStyles, useTheme } from '../theme';
import {
  createOfflineSOS,
  markBluetoothRelayConfirmed,
  markBluetoothSent,
} from '../services/offlineSosService';
import {
  ensureBluetoothReady,
  scanForDevices,
  connectToDevice,
  sendPacket,
  waitForRelayAcknowledgement,
  disconnect,
} from '../services/bluetooth/bleTransport';

function errorDetails(error) {
  const message = typeof error?.message === 'string'
    ? error.message.trim()
    : typeof error === 'string' ? error.trim() : '';
  return message ? message.slice(0, 240) : 'The device did not provide more details.';
}

export default function OfflineSOSScreen() {
  useTheme();
  const router = useRouter();
  const [message, setMessage] = useState('I am here. Please come and help me.');
  const [stage, setStage] = useState('ready');
  const [devices, setDevices] = useState([]);
  const [event, setEvent] = useState(null);
  const [error, setError] = useState('');
  const stopScan = useRef(null);
  const device = useRef(null);

  useEffect(() => () => { stopScan.current?.(); disconnect(device.current); }, []);

  async function findPhone() {
    setError('');
    setDevices([]);
    setStage('checking_bluetooth');
    try {
      await ensureBluetoothReady();
      setStage('waiting_for_phone');
      stopScan.current?.();
      stopScan.current = scanForDevices(
        (found) => setDevices((current) => current.some((item) => item.id === found.id) ? current : [...current, found]),
        (scanError) => {
          console.error('[Offline SOS] Bluetooth scan failed:', scanError);
          setStage('failed');
          setError(`Bluetooth scan failed: ${errorDetails(scanError)}`);
        }
      );
    } catch (bluetoothError) {
      console.error('[Offline SOS] Bluetooth setup failed:', bluetoothError);
      setStage('failed');
      setError(`Could not start Bluetooth: ${errorDetails(bluetoothError)}`);
    }
  }

  async function createAndFind() {
    let step = 'request location permission';
    try {
      setError('');
      setStage('locating');
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') throw new Error('Location permission is required for an offline SOS');
      step = 'get a GPS fix';
      const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      step = 'save the SOS on this phone';
      const saved = await createOfflineSOS(fix.coords, message);
      setEvent(saved);
      await findPhone();
    } catch (createError) {
      console.error(`[Offline SOS] Failed to ${step}:`, createError);
      setStage('failed');
      setError(`Could not ${step}: ${errorDetails(createError)}`);
    }
  }

  async function send(deviceInfo) {
    let bluetoothWriteCompleted = false;
    try {
      setStage('sending');
      setError('');
      stopScan.current?.();
      device.current = await connectToDevice(deviceInfo.id);
      await sendPacket(device.current, event.packet);
      bluetoothWriteCompleted = true;
      await markBluetoothSent(event.eventId);
      setStage('waiting_for_relay');
      const acknowledgement = await waitForRelayAcknowledgement(
        device.current,
        event.eventId,
        (update) => {
          if (update.status === 'received') setStage('received_by_gateway');
          else if (update.status === 'queued') setStage('waiting_for_internet');
        }
      );
      if (acknowledgement?.status === 'relayed' && acknowledgement.backendSosId) {
        await markBluetoothRelayConfirmed(event.eventId, acknowledgement.backendSosId);
        setEvent((current) => ({ ...current, backendSosId: acknowledgement.backendSosId }));
        setStage('relay_confirmed');
      } else if (acknowledgement?.status === 'expired') {
        setStage('relay_expired');
      } else if (acknowledgement?.status === 'queued') {
        setStage('waiting_for_internet');
      } else if (acknowledgement?.status === 'received') {
        setStage('received_by_gateway');
      } else {
        setStage('sent_without_confirmation');
      }
    } catch (sendError) {
      console.error('[Offline SOS] Bluetooth send failed:', sendError);
      if (bluetoothWriteCompleted) {
        setStage('sent_without_confirmation');
        setError(`The SOS was sent over Bluetooth, but relay confirmation could not be read: ${errorDetails(sendError)}`);
      } else {
        setStage('failed');
        setError(`Bluetooth send failed: ${errorDetails(sendError)}`);
      }
    } finally {
      await disconnect(device.current);
      device.current = null;
    }
  }

  return (
    <Screen style={styles.screen}>
      <KeyboardAwareScrollView contentContainerStyle={styles.content}>
        <Overline>Offline SOS</Overline>
        <Text style={styles.title}>Send over Bluetooth</Text>
        <Text style={styles.body}>Your SOS is saved on this phone before Bluetooth transmission begins. After delivery, this phone waits for the nearby gateway to confirm that RESQORA accepted the relay.</Text>
        <Field label="Emergency message" value={message} onChangeText={setMessage} multiline maxLength={300} />
        <Card>
          <Pill label={stage.replaceAll('_', ' ')} tone={stage === 'failed' || stage === 'relay_expired' ? 'danger' : stage === 'relay_confirmed' ? 'safe' : 'info'} />
          {event ? <Text style={styles.body}>SOS ID: {event.eventId}{'\n'}Location: {event.packet.originalLatitude.toFixed(6)}, {event.packet.originalLongitude.toFixed(6)}</Text> : null}
          {stage === 'relay_confirmed' ? <Text style={styles.confirmation}>The nearby gateway relayed your SOS, and RESQORA accepted it. Server SOS ID: {event.backendSosId}</Text> : null}
          {stage === 'received_by_gateway' ? <Text style={styles.body}>The nearby phone confirmed it saved your SOS, but internet relay is not confirmed yet.</Text> : null}
          {stage === 'waiting_for_internet' ? <Text style={styles.body}>The nearby phone has queued the SOS and is waiting for internet. Relay is not confirmed yet.</Text> : null}
          {stage === 'waiting_for_relay' ? <Text style={styles.body}>Bluetooth sent the SOS. Waiting for the nearby phone and RESQORA server to confirm the relay…</Text> : null}
          {stage === 'sent_without_confirmation' ? <Text style={styles.body}>Bluetooth sent the packet, but no gateway or server confirmation arrived. Do not treat this as a confirmed relay.</Text> : null}
          {stage === 'relay_expired' ? <Text style={styles.error}>The receiving phone reported that this SOS had expired and was not relayed.</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </Card>
        {!event ? <Button label="Save SOS and find a phone" icon="location" onPress={createAndFind} loading={stage === 'locating'} /> : null}
        {event && stage === 'waiting_for_phone' ? <Text style={styles.body}>Waiting for a nearby compatible phone…</Text> : null}
        {devices.map((item) => <Button key={item.id} label={`Send to ${item.name}`} icon="bluetooth" onPress={() => send(item)} loading={stage === 'sending'} tone="safe" />)}
        {['relay_confirmed', 'received_by_gateway', 'waiting_for_internet', 'sent_without_confirmation', 'relay_expired'].includes(stage) ? <>
          {stage !== 'waiting_for_internet' ? null : <Text style={styles.body}>Keep this screen open and connected briefly; the gateway will send a server confirmation if it gets internet before this connection closes.</Text>}
          {stage !== 'relay_confirmed' && stage !== 'relay_expired' ? <Button label="Try another nearby phone" icon="bluetooth" onPress={findPhone} variant="outline" /> : null}
          <Button label="Done" onPress={() => router.back()} variant="outline" />
        </> : null}
        {stage === 'failed' ? <Button label="Try again" onPress={event ? findPhone : createAndFind} variant="outline" /> : null}
      </KeyboardAwareScrollView>
    </Screen>
  );
}

const styles = themeStyles(StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: Space.xl, gap: Space.lg },
  title: { ...Type.title, color: Colors.text },
  body: { ...Type.body, color: Colors.muted, lineHeight: 22 },
  confirmation: { ...Type.body, color: Colors.safe, fontWeight: '700', lineHeight: 22 },
  error: { color: Colors.danger, ...Type.caption },
}));
