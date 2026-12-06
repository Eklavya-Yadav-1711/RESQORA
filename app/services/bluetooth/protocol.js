export const PROTOCOL_VERSION = 1;
export const SERVICE_UUID = '7d6f0001-7c5e-4b6e-9f4f-524553514f52';
export const RX_CHARACTERISTIC_UUID = '7d6f0002-7c5e-4b6e-9f4f-524553514f52';
export const TX_CHARACTERISTIC_UUID = '7d6f0003-7c5e-4b6e-9f4f-524553514f52';
export const MAX_MESSAGE_LENGTH = 300;
export const MAX_PACKET_BYTES = 8192;
const MAX_FRAME_COUNT = 2048;
const MAX_FRAME_DATA_LENGTH = 160;
const FRAME_TIMEOUT_MS = 20000;

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

export function getSOSAcknowledgementKey(sosId) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < sosId.length; index += 1) {
    hash ^= sosId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function validateSOSPacket(packet) {
  if (!packet || typeof packet !== 'object') throw new Error('SOS packet is missing');
  if (packet.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported SOS protocol version');
  if (packet.packetType !== 'SOS') throw new Error('Unsupported Bluetooth packet type');
  if (typeof packet.sosId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(packet.sosId)) throw new Error('Invalid SOS event ID');
  if (typeof packet.originDeviceId !== 'string' || packet.originDeviceId.length < 8 || packet.originDeviceId.length > 128) throw new Error('Invalid origin device ID');
  if (packet.originUserId != null && !(
    (typeof packet.originUserId === 'number' && Number.isSafeInteger(packet.originUserId) && packet.originUserId > 0)
    || (typeof packet.originUserId === 'string' && /^[1-9]\d{0,127}$/.test(packet.originUserId))
  )) throw new Error('Invalid origin user ID');
  if (packet.originSenderName != null && (typeof packet.originSenderName !== 'string' || packet.originSenderName.length > 80)) throw new Error('Invalid sender name');
  if (!isNumber(packet.originalLatitude) || packet.originalLatitude < -90 || packet.originalLatitude > 90) throw new Error('Invalid original latitude');
  if (!isNumber(packet.originalLongitude) || packet.originalLongitude < -180 || packet.originalLongitude > 180) throw new Error('Invalid original longitude');
  if (packet.locationAccuracyMeters != null && (!isNumber(packet.locationAccuracyMeters) || packet.locationAccuracyMeters < 0 || packet.locationAccuracyMeters > 100000)) throw new Error('Invalid location accuracy');
  if (typeof packet.locationCapturedAt !== 'string' || Number.isNaN(Date.parse(packet.locationCapturedAt))) throw new Error('Invalid location timestamp');
  if (typeof packet.createdAt !== 'string' || Number.isNaN(Date.parse(packet.createdAt))) throw new Error('Invalid SOS timestamp');
  if (typeof packet.message !== 'string' || packet.message.length > MAX_MESSAGE_LENGTH) throw new Error('SOS message is too long');
  if (packet.hopCount !== 0) throw new Error('Only single-hop SOS packets are supported');
  return packet;
}

export function createPacketFrameAssembler() {
  let frames = [];
  let receivedCount = 0;
  let expectedTotal = null;
  let totalLength = 0;
  let lastFrameAt = 0;

  function reset() {
    frames = [];
    receivedCount = 0;
    expectedTotal = null;
    totalLength = 0;
    lastFrameAt = 0;
  }

  return {
    reset,
    push(frame) {
      try {
        const now = Date.now();
        if (lastFrameAt && now - lastFrameAt > FRAME_TIMEOUT_MS) reset();
        const match = /^([1-9]\d{0,3})\/([1-9]\d{0,3}):([A-Za-z0-9+/]{1,160}={0,2})$/.exec(frame);
        if (!match) throw new Error('Malformed Bluetooth frame');

        const index = Number(match[1]);
        const total = Number(match[2]);
        const data = match[3];
        if (total > MAX_FRAME_COUNT || index > total || data.length > MAX_FRAME_DATA_LENGTH) {
          throw new Error('Bluetooth frame exceeds protocol limits');
        }
        if (index < total && data.includes('=')) throw new Error('Malformed Bluetooth frame padding');
        if (expectedTotal !== null && expectedTotal !== total) reset();
        if (expectedTotal === null) expectedTotal = total;

        const previous = frames[index - 1];
        if (previous !== undefined) {
          if (previous !== data) throw new Error('Conflicting duplicate Bluetooth frame');
          lastFrameAt = now;
          return null;
        }

        totalLength += data.length;
        if (totalLength > Math.ceil(MAX_PACKET_BYTES / 3) * 4) {
          throw new Error('SOS packet is too large');
        }
        frames[index - 1] = data;
        receivedCount += 1;
        lastFrameAt = now;
        if (receivedCount !== expectedTotal) return null;

        const encoded = frames.join('');
        reset();
        if (typeof atob !== 'function') throw new Error('This build is missing Bluetooth packet decoding support');
        const binary = atob(encoded);
        let escaped = '';
        for (let position = 0; position < binary.length; position += 1) {
          escaped += `%${binary.charCodeAt(position).toString(16).padStart(2, '0')}`;
        }
        return validateSOSPacket(JSON.parse(decodeURIComponent(escaped)));
      } catch (error) {
        reset();
        throw error;
      }
    },
  };
}

export function buildSOSPacket({ sosId, originDeviceId, originUserId, originSenderName, coords, message }) {
  const packet = {
    protocolVersion: PROTOCOL_VERSION,
    packetType: 'SOS',
    sosId,
    originDeviceId,
    originUserId: originUserId ?? null,
    originSenderName: typeof originSenderName === 'string' ? originSenderName.trim().slice(0, 80) : null,
    originalLatitude: coords.latitude,
    originalLongitude: coords.longitude,
    locationAccuracyMeters: Number.isFinite(coords.accuracy) ? coords.accuracy : null,
    locationCapturedAt: new Date(coords.timestamp || Date.now()).toISOString(),
    message: String(message || '').trim().slice(0, MAX_MESSAGE_LENGTH),
    createdAt: new Date().toISOString(),
    receivedVia: 'bluetooth',
    hopCount: 0,
    forwardStatus: 'pending',
  };
  return validateSOSPacket(packet);
}
