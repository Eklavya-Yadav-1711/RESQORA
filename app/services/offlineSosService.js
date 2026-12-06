import { getStoredUser } from './api';
import { getDeviceId } from './bluetooth/deviceIdentity';
import { buildSOSPacket } from './bluetooth/protocol';
import { saveOutgoingEvent, saveIncomingEvent, updateOfflineEvent } from './bluetooth/localSosStore';

export async function createOfflineSOS(coords, message) {
  if (!coords || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) {
    throw new Error('A valid GPS fix is required before creating an offline SOS');
  }
  const user = await getStoredUser();
  const packet = buildSOSPacket({
    sosId: `sos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    originDeviceId: await getDeviceId(),
    originUserId: user?.id ?? null,
    originSenderName: user?.name,
    coords,
    message,
  });
  return await saveOutgoingEvent(packet);
}

export async function receiveBluetoothSOS(packet) {
  return await saveIncomingEvent(packet);
}

export async function markBluetoothSent(eventId) {
  return await updateOfflineEvent(eventId, { status: 'sent_to_device', sentAt: new Date().toISOString() });
}

export async function markBluetoothRelayConfirmed(eventId, backendSosId) {
  return await updateOfflineEvent(eventId, {
    status: 'accepted_by_backend',
    relayStatus: 'confirmed',
    backendSosId,
    relayedAt: new Date().toISOString(),
  });
}
