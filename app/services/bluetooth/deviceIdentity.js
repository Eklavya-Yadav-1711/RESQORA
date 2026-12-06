import AsyncStorage from '@react-native-async-storage/async-storage';

const DEVICE_ID_KEY = 'resqora:bluetooth-device-id:v1';

function createId() {
  return `rq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

export async function getDeviceId() {
  const existing = await AsyncStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const id = createId();
  await AsyncStorage.setItem(DEVICE_ID_KEY, id);
  return id;
}
