import { DeviceEventEmitter, Platform } from 'react-native';
import {
  SERVICE_UUID,
  RX_CHARACTERISTIC_UUID,
  TX_CHARACTERISTIC_UUID,
  createPacketFrameAssembler,
  getSOSAcknowledgementKey,
} from './protocol';

let peripheral;
let configured = false;

export async function startAdvertising() {
  if (Platform.OS !== 'android') return { supported: false, reason: 'This BLE peripheral adapter is only verified on Android' };
  try {
    peripheral = peripheral || require('react-native-ble-peripheral');
    if (!peripheral || typeof peripheral.addService !== 'function' || typeof peripheral.start !== 'function') {
      throw new Error('BLE peripheral native module is not included in this app build. Install the custom RESQORA build, not Expo Go.');
    }
    if (!configured) {
      peripheral.addService(SERVICE_UUID, true);
      peripheral.addCharacteristicToService(SERVICE_UUID, RX_CHARACTERISTIC_UUID, 16, 8);
      peripheral.addCharacteristicToService(SERVICE_UUID, TX_CHARACTERISTIC_UUID, 1, 18);
      peripheral.setName('RESQORA');
      configured = true;
    }
    await peripheral.start();
    return { supported: true };
  } catch (error) {
    return { supported: false, reason: error.message || 'BLE advertising failed' };
  }
}

export function stopAdvertising() {
  try { peripheral?.stop(); } catch { /* native cleanup is best effort */ }
}

export async function publishBluetoothSOSAcknowledgement(sosId, status, backendSosId = null) {
  if (!peripheral || !['received', 'queued', 'relayed', 'expired'].includes(status)) {
    throw new Error('Bluetooth SOS acknowledgement cannot be published');
  }
  const statusCode = { received: 'R', queued: 'Q', relayed: 'A', expired: 'X' }[status];
  const serverId = status === 'relayed' ? Number(backendSosId).toString(36) : '';
  if (status === 'relayed' && (!Number.isSafeInteger(Number(backendSosId)) || Number(backendSosId) <= 0)) {
    throw new Error('RESQORA returned an invalid server SOS ID for the Bluetooth acknowledgement');
  }
  const acknowledgement = `${getSOSAcknowledgementKey(sosId)}${statusCode}${serverId}`;
  if (acknowledgement.length > 20) throw new Error('Bluetooth SOS acknowledgement exceeds the GATT read limit');
  const bytes = Array.from(acknowledgement, (character) => character.charCodeAt(0));
  if (typeof peripheral.setCharacteristicValue !== 'function') {
    throw new Error('This RESQORA build cannot confirm Bluetooth SOS relays');
  }
  await peripheral.setCharacteristicValue(SERVICE_UUID, TX_CHARACTERISTIC_UUID, bytes);
}

export function listenForPeripheralPackets(onPacket, onError) {
  if (Platform.OS !== 'android') return { remove() {} };
  const assemblers = new Map();
  return DeviceEventEmitter.addListener('BLEPeripheralData', (event) => {
    try {
      if (typeof event?.device !== 'string' || !Array.isArray(event.data) || event.data.length === 0) {
        throw new Error('Bluetooth packet is missing its device or data');
      }
      const now = Date.now();
      for (const [deviceId, entry] of assemblers) {
        if (now - entry.lastFrameAt > 20000) {
          entry.assembler.reset();
          assemblers.delete(deviceId);
        }
      }
      let entry = assemblers.get(event.device);
      if (!entry) {
        if (assemblers.size >= 8) throw new Error('Too many simultaneous Bluetooth transfers');
        entry = { assembler: createPacketFrameAssembler(), lastFrameAt: now };
        assemblers.set(event.device, entry);
      }
      if (!event.data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
        throw new Error('Bluetooth packet contains invalid bytes');
      }
      entry.lastFrameAt = now;
      const frame = String.fromCharCode(...event.data);
      const packet = entry.assembler.push(frame);
      if (packet) {
        assemblers.delete(event.device);
        onPacket(packet, event.device);
      }
    } catch (error) {
      onError?.(error);
    }
  });
}
