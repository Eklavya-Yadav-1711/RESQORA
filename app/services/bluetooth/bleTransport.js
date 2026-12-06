import { BleManager, State } from 'react-native-ble-plx';
import { Platform } from 'react-native';
import {
  SERVICE_UUID, RX_CHARACTERISTIC_UUID, TX_CHARACTERISTIC_UUID, MAX_PACKET_BYTES,
  createPacketFrameAssembler, validateSOSPacket, getSOSAcknowledgementKey,
} from './protocol';
import { requestBluetoothPermissions } from './blePermissions';

const MAX_WRITE_BYTES = 20;
const manager = new BleManager();
let activeScanStop = null;

function bytesToBase64(value) {
  if (typeof btoa !== 'function') {
    throw new Error('This build is missing Bluetooth packet encoding support');
  }
  const encoded = encodeURIComponent(value).replace(
    /%([0-9A-F]{2})/g,
    (_, hex) => String.fromCharCode(parseInt(hex, 16))
  );
  let binary = '';
  for (let index = 0; index < encoded.length; index += 1) {
    binary += String.fromCharCode(encoded.charCodeAt(index));
  }
  return btoa(binary);
}

function base64ToString(value) {
  if (typeof atob !== 'function') {
    throw new Error('This build is missing Bluetooth packet decoding support');
  }
  const binary = atob(value);
  let encoded = '';
  for (let index = 0; index < binary.length; index += 1) {
    encoded += `%${binary.charCodeAt(index).toString(16).padStart(2, '0')}`;
  }
  return decodeURIComponent(encoded);
}

function chunksFor(packet) {
  const encoded = bytesToBase64(JSON.stringify(packet));
  if (encoded.length > Math.ceil(MAX_PACKET_BYTES / 3) * 4) throw new Error('SOS packet is too large');
  let total = 1;
  let chunkSize = 0;
  while (true) {
    chunkSize = MAX_WRITE_BYTES - `${total}/${total}:`.length;
    if (chunkSize < 1) throw new Error('SOS packet requires too many Bluetooth frames');
    const nextTotal = Math.ceil(encoded.length / chunkSize);
    if (nextTotal === total) break;
    total = nextTotal;
  }
  return Array.from({ length: total }, (_, index) =>
    `${index + 1}/${total}:${encoded.slice(index * chunkSize, (index + 1) * chunkSize)}`
  );
}

export async function getBluetoothState() {
  if (Platform.OS === 'web') return 'unsupported';
  if (typeof manager.state !== 'function') throw new Error('BLE native module is not included in this app build');
  return await manager.state();
}

export async function ensureBluetoothReady() {
  if (Platform.OS === 'web') throw new Error('Bluetooth is unavailable on web');
  if (typeof manager.state !== 'function' || typeof manager.startDeviceScan !== 'function') {
    throw new Error('BLE native module is not included in this app build. Install the custom RESQORA build, not Expo Go.');
  }
  if (!await requestBluetoothPermissions()) throw new Error('Bluetooth permission was denied');
  const state = await manager.state();
  if (state !== State.PoweredOn) throw new Error(state === State.PoweredOff ? 'Bluetooth is turned off' : `Bluetooth is ${state}`);
  return true;
}

export function scanForDevices(onDevice, onError) {
  if (typeof manager.startDeviceScan !== 'function') {
    onError?.(new Error('BLE scanning is unavailable in this app build'));
    return () => {};
  }
  activeScanStop?.();
  let active = true;
  let timeout;
  const stop = () => {
    if (!active) return;
    active = false;
    clearTimeout(timeout);
    if (activeScanStop === stop) activeScanStop = null;
    manager.stopDeviceScan().catch((error) => onError?.(error));
  };
  activeScanStop = stop;
  timeout = setTimeout(() => {
    if (!active) return;
    stop();
    onError?.(new Error('Bluetooth scan timed out. Try again.'));
  }, 30000);
  // Some Android BLE stacks omit 128-bit service UUIDs from the scan-filter
  // match even when the peripheral advertises its complete local name.
  manager.startDeviceScan(null, { allowDuplicates: false }, (error, device) => {
    if (!active) return;
    if (error) {
      stop();
      onError?.(error);
      return;
    }
    if (!device?.id) return;
    const advertisesService = (device.serviceUUIDs || []).some(
      (uuid) => uuid.toLowerCase() === SERVICE_UUID
    );
    const advertisesResqoraName = [device.name, device.localName]
      .some((name) => typeof name === 'string' && name.trim().toLowerCase() === 'resqora');
    if (advertisesService || advertisesResqoraName) {
      onDevice?.({ id: device.id, name: device.name || device.localName || 'RESQORA phone', rssi: device.rssi });
    }
  }).catch((error) => {
    if (!active) return;
    stop();
    onError?.(error);
  });
  return stop;
}

export async function connectToDevice(deviceId) {
  const device = await manager.connectToDevice(deviceId, { timeout: 10000 });
  try {
    await device.discoverAllServicesAndCharacteristics();
    const services = await device.services();
    if (!services.some((service) => service.uuid.toLowerCase() === SERVICE_UUID)) {
      throw new Error('This phone is not exposing the RESQORA SOS Bluetooth service. Keep RESQORA open on the receiving phone and retry.');
    }
    return device;
  } catch (error) {
    await disconnect(device);
    throw error;
  }
}

export async function sendPacket(device, packet, onProgress) {
  validateSOSPacket(packet);
  const chunks = chunksFor(packet);
  for (let index = 0; index < chunks.length; index += 1) {
    await device.writeCharacteristicWithResponseForService(
      SERVICE_UUID,
      RX_CHARACTERISTIC_UUID,
      bytesToBase64(chunks[index])
    );
    onProgress?.((index + 1) / chunks.length);
  }
}

export async function waitForRelayAcknowledgement(device, sosId, onAcknowledgement, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;

  while (Date.now() < deadline) {
    const characteristic = await device.readCharacteristicForService(SERVICE_UUID, TX_CHARACTERISTIC_UUID);
    if (characteristic?.value && typeof atob === 'function') {
      const value = atob(characteristic.value);
      const match = /^([a-f0-9]{8})([RQAX])([0-9a-z]*)$/i.exec(value);
      if (match && match[1].toLowerCase() === getSOSAcknowledgementKey(sosId)) {
        const status = { R: 'received', Q: 'queued', A: 'relayed', X: 'expired' }[match[2].toUpperCase()];
        latest = {
          sosId,
          status,
          backendSosId: status === 'relayed' ? String(parseInt(match[3], 36)) : null,
        };
        onAcknowledgement?.(latest);
        if (['relayed', 'expired'].includes(status)) return latest;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  return latest;
}

export function listenForPackets(device, onPacket, onError) {
  const assembler = createPacketFrameAssembler();
  return device.monitorCharacteristicForService(SERVICE_UUID, TX_CHARACTERISTIC_UUID, (error, characteristic) => {
    if (error) {
      assembler.reset();
      onError?.(error);
      return;
    }
    try {
      const frame = base64ToString(characteristic.value || '');
      const packet = assembler.push(frame);
      if (packet) onPacket(packet);
    } catch (error) {
      assembler.reset();
      onError?.(error);
    }
  });
}

export async function disconnect(device) {
  if (device) await manager.cancelDeviceConnection(device.id).catch(() => {});
}

export { State };
