import { useCallback, useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';
import { useRouter, useSegments } from 'expo-router';
import { getStoredUser } from '../services/api';
import {
  getOfflineEvent,
  listOfflineEvents,
  updateOfflineEvent,
} from '../services/bluetooth/localSosStore';
import {
  startBluetoothReceiver,
  stopBluetoothReceiver,
} from '../services/bluetooth/bluetoothReceiver';
import { publishBluetoothSOSAcknowledgement } from '../services/bluetooth/blePeripheral';
import { receiveBluetoothSOS } from '../services/offlineSosService';
import { forwardBluetoothSOS } from '../services/gatewayService';
import {
  notifyBluetoothSOS,
  onBluetoothNotificationOpened,
} from '../services/notifications';
import { safeErrorMessage } from '../services/safeError';

const SOS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function publishAcknowledgement(eventId, status, backendSosId) {
  try {
    await publishBluetoothSOSAcknowledgement(eventId, status, backendSosId);
  } catch (error) {
    console.warn(`Could not confirm Bluetooth SOS ${eventId}: ${safeErrorMessage(error)}`);
  }
}

export default function BluetoothSOSReceiver() {
  const router = useRouter();
  const segments = useSegments();
  const routerRef = useRef(router);
  const forwarding = useRef(new Set());
  const reportedReceiverError = useRef(null);

  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const forwardPending = useCallback(async () => {
    const user = await getStoredUser();
    if (!user) return;
    const events = await listOfflineEvents();
    for (const event of events) {
      if (event.direction !== 'incoming' || event.forwardStatus === 'accepted' || forwarding.current.has(event.eventId)) continue;
      const packetTime = Date.parse(event.packet?.createdAt || '');
      if (!Number.isFinite(packetTime) || Date.now() - packetTime >= SOS_MAX_AGE_MS) {
        await updateOfflineEvent(event.eventId, {
          forwardStatus: 'expired',
          status: 'expired',
          lastError: 'This SOS is older than 24 hours and was not relayed.',
        });
        await publishAcknowledgement(event.eventId, 'expired');
        continue;
      }

      forwarding.current.add(event.eventId);
      try {
        const forwarded = await forwardBluetoothSOS(event);
        await publishAcknowledgement(event.eventId, 'relayed', forwarded.backendRecordId);
      } catch (error) {
        await publishAcknowledgement(event.eventId, 'queued');
        console.warn(`Bluetooth SOS ${event.eventId} is queued for retry: ${safeErrorMessage(error)}`);
      } finally {
        forwarding.current.delete(event.eventId);
      }
    }
  }, []);

  const handlePacket = useCallback(async (packet) => {
    const result = await receiveBluetoothSOS(packet);
    if (!result.duplicate) {
      await publishAcknowledgement(result.event.eventId, 'received');
    } else if (result.event.forwardStatus === 'accepted') {
      await publishAcknowledgement(result.event.eventId, 'relayed', result.event.backendRecordId);
      return;
    }

    if (!result.duplicate && AppState.currentState === 'active') {
      routerRef.current.push({
        pathname: '/incoming-bluetooth-sos',
        params: { eventId: result.event.eventId },
      });
    } else if (!result.duplicate) {
      try {
        const notified = await notifyBluetoothSOS(result.event);
        if (!notified) console.warn('Bluetooth SOS was saved, but notification permission is disabled.');
      } catch (error) {
        console.warn(`Could not show Bluetooth SOS notification: ${safeErrorMessage(error)}`);
      }
    }
    await forwardPending();
  }, [forwardPending]);

  useEffect(() => {
    let cancelled = false;
    const rootRoute = segments[0];
    const isAuthRoute = ['login', 'register', 'forgot-password', 'reset-password'].includes(rootRoute);

    async function startIfAuthenticated() {
      if (isAuthRoute) {
        stopBluetoothReceiver();
        return;
      }
      const user = await getStoredUser();
      if (cancelled) return;
      if (!user) {
        stopBluetoothReceiver();
        return;
      }
      try {
        await startBluetoothReceiver(handlePacket, (error) => {
          console.warn(`Bluetooth SOS receiver: ${safeErrorMessage(error)}`);
        });
        reportedReceiverError.current = null;
      } catch (error) {
        const message = safeErrorMessage(error);
        console.warn(`Bluetooth SOS receiver could not start: ${message}`);
        if (reportedReceiverError.current !== message) {
          reportedReceiverError.current = message;
          Alert.alert(
            'Bluetooth SOS reception is unavailable',
            `${message}. Open the Bluetooth screen to retry setup.`
          );
        }
      }
      await forwardPending();
    }

    startIfAuthenticated().catch((error) => {
      console.warn(`Bluetooth SOS setup failed: ${safeErrorMessage(error)}`);
    });
    return () => { cancelled = true; };
  }, [segments, handlePacket, forwardPending]);

  useEffect(() => {
    const retryTimer = setInterval(() => {
      forwardPending().catch((error) => {
        console.warn(`Could not retry queued Bluetooth SOS alerts: ${safeErrorMessage(error)}`);
      });
    }, 30000);
    const appState = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      forwardPending().catch((error) => {
        console.warn(`Could not retry queued Bluetooth SOS alerts: ${safeErrorMessage(error)}`);
      });
    });
    const unsubscribe = onBluetoothNotificationOpened((data) => {
      routerRef.current.push({
        pathname: '/incoming-bluetooth-sos',
        params: { eventId: String(data.eventId) },
      });
    });
    return () => {
      clearInterval(retryTimer);
      appState.remove();
      unsubscribe();
    };
  }, [forwardPending]);

  return null;
}
