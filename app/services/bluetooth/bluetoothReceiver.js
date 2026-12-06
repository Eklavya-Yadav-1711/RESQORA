import { ensureBluetoothReady } from './bleTransport';
import {
  listenForPeripheralPackets,
  startAdvertising,
  stopAdvertising,
} from './blePeripheral';

let packetSubscription = null;
let startPromise = null;
let packetHandler = null;
let errorHandler = null;
let receiverState = { status: 'stopped', error: null };
const stateListeners = new Set();

function publish(status, error = null) {
  receiverState = { status, error };
  stateListeners.forEach((listener) => listener(receiverState));
}

export function getBluetoothReceiverState() {
  return receiverState;
}

export function subscribeBluetoothReceiver(listener) {
  stateListeners.add(listener);
  listener(receiverState);
  return () => stateListeners.delete(listener);
}

export async function startBluetoothReceiver(onPacket, onError) {
  if (onPacket) packetHandler = onPacket;
  if (onError) errorHandler = onError;
  if (receiverState.status === 'listening') return;
  if (startPromise) return await startPromise;

  startPromise = (async () => {
    publish('starting');
    try {
      await ensureBluetoothReady();
      packetSubscription?.remove();
      packetSubscription = listenForPeripheralPackets((packet) => {
        Promise.resolve(packetHandler?.(packet)).catch((error) => errorHandler?.(error));
      }, (error) => {
        errorHandler?.(error);
      });
      const result = await startAdvertising();
      if (!result.supported) throw new Error(result.reason);
      publish('listening');
    } catch (error) {
      packetSubscription?.remove();
      packetSubscription = null;
      stopAdvertising();
      publish('failed', error.message || 'Bluetooth receiver could not start');
      throw error;
    } finally {
      startPromise = null;
    }
  })();
  return await startPromise;
}

export async function retryBluetoothReceiver() {
  if (!packetHandler) throw new Error('Bluetooth SOS receiver is not initialized yet');
  return await startBluetoothReceiver(packetHandler, errorHandler);
}

export function stopBluetoothReceiver() {
  packetSubscription?.remove();
  packetSubscription = null;
  stopAdvertising();
  publish('stopped');
}
