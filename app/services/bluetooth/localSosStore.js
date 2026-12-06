import AsyncStorage from '@react-native-async-storage/async-storage';
import { validateSOSPacket } from './protocol';

const EVENTS_KEY = 'resqora:offline-sos-events:v1';

async function readEvents() {
  const value = await AsyncStorage.getItem(EVENTS_KEY);
  try { return value ? JSON.parse(value) : []; } catch { throw new Error('Offline SOS storage is corrupted'); }
}

async function writeEvents(events) {
  await AsyncStorage.setItem(EVENTS_KEY, JSON.stringify(events));
}

export async function saveOutgoingEvent(packet) {
  validateSOSPacket(packet);
  const events = await readEvents();
  const existing = events.find((event) => event.eventId === packet.sosId);
  if (existing) return existing;
  const event = { eventId: packet.sosId, packet, direction: 'outgoing', transport: 'bluetooth', status: 'saved_locally', retryCount: 0, createdAt: new Date().toISOString() };
  await writeEvents([event, ...events]);
  return event;
}

export async function saveIncomingEvent(packet) {
  validateSOSPacket(packet);
  const events = await readEvents();
  const existing = events.find((event) => event.eventId === packet.sosId);
  if (existing) return { event: existing, duplicate: true };
  const event = { eventId: packet.sosId, packet: { ...packet, receivedVia: 'bluetooth' }, direction: 'incoming', transport: 'bluetooth', status: 'received_via_bluetooth', forwardStatus: 'pending', retryCount: 0, createdAt: new Date().toISOString() };
  await writeEvents([event, ...events]);
  return { event, duplicate: false };
}

export async function listOfflineEvents() { return await readEvents(); }
export async function getOfflineEvent(eventId) { return (await readEvents()).find((event) => event.eventId === String(eventId)) || null; }

export async function updateOfflineEvent(eventId, patch) {
  const events = await readEvents();
  const index = events.findIndex((event) => event.eventId === String(eventId));
  if (index < 0) throw new Error('Offline SOS event was not found');
  events[index] = { ...events[index], ...patch };
  await writeEvents(events);
  return events[index];
}
