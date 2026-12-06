import { authFetch } from './api';
import { updateOfflineEvent } from './bluetooth/localSosStore';

export async function forwardBluetoothSOS(event) {
  if (!event?.packet || event.direction !== 'incoming') throw new Error('Only an incoming Bluetooth SOS can be forwarded');
  if (event.forwardStatus === 'accepted') return event;
  await updateOfflineEvent(event.eventId, { forwardStatus: 'uploading', status: 'uploading_to_resqora' });
  try {
    const result = await authFetch('/sos/relay', {
      method: 'POST',
      body: JSON.stringify({ packet: event.packet }),
    });
    return await updateOfflineEvent(event.eventId, {
      forwardStatus: 'accepted',
      status: 'accepted_by_backend',
      backendRecordId: result.sosId,
    });
  } catch (error) {
    await updateOfflineEvent(event.eventId, { forwardStatus: 'retry_available', status: 'forwarding_failed', lastError: error.message, retryCount: (event.retryCount || 0) + 1 });
    throw error;
  }
}
