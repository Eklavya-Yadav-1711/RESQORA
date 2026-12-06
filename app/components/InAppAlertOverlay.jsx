import React, { useEffect, useRef, useState } from 'react';
import { Alert, Animated, AppState, StyleSheet, Text, Vibration, View } from 'react-native';
import { useRouter, useSegments } from 'expo-router';
import {
  cacheSOSAlert, connectSocket, getIncomingSOS, getStoredUser, getSOSImageSource,
  getDismissedSOSAlerts, rememberDismissedSOSAlert, withdrawFromSOS,
} from '../services/api';
import { formatKm } from '../services/format';
import { Button, Card, Overline } from './ui';
import Photo from './Photo';
import { Colors, Space, Type, themeStyles, useTheme } from '../theme';

function normalize(data) {
  const location = data?.location || {
    lat: Number(data?.victim_lat),
    lon: Number(data?.victim_lon),
  };
  const lat = Number(location?.lat);
  const lon = Number(location?.lon);
  if (!data || !data.id && !data.sosId || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    ...data,
    sosId: data.sosId || data.id,
    startedAt: data.startedAt || data.started_at,
    victim: data.victim || { id: data.victim_id, name: data.victim_name || 'Someone nearby' },
    message: data.message || 'Someone nearby needs help.',
    location: { lat, lon },
    distance: data.distance != null && Number.isFinite(Number(data.distance))
      ? Number(data.distance)
      : null,
  };
}

export default function InAppAlertOverlay() {
  useTheme();
  const router = useRouter();
  const segments = useSegments();
  const isHome = segments[segments.length - 1] === 'index';
  const [alert, setAlert] = useState(null);
  const y = useRef(new Animated.Value(400)).current;
  const current = useRef(null);
  const dismissed = useRef(new Set());
  const user = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let socket;

    async function start() {
      const stored = await getStoredUser();
      if (cancelled || !stored) return;
      user.current = stored;
      try {
        const dismissedIds = await getDismissedSOSAlerts(stored.id);
        dismissedIds.forEach((id) => dismissed.current.add(String(id)));
      } catch (error) {
        console.error('Unable to load locally dismissed SOS alerts', error);
      }
      if (cancelled) return;
      socket = connectSocket(stored.id);
      socket.on('sos_ended', onEnded);
      poll();
    }

    async function poll() {
      if (isHome) return;
      try {
        const data = await getIncomingSOS();
        const alerts = Array.isArray(data?.alerts) ? data.alerts : [];
        if (current.current && !alerts.some((item) =>
          String(item.sosId || item.id) === String(current.current)
        )) {
          current.current = null;
          setAlert(null);
        }
        const next = alerts.map(normalize).find((item) =>
          item && !dismissed.current.has(String(item.sosId))
        );
        if (next) show(next);
      } catch (error) {
        console.error('Unable to refresh incoming SOS alerts', error);
      }
    }

    function onEnded(data) {
      const endedId = data?.sosId ?? data?.id;
      if (String(endedId) !== String(current.current)) return;
      current.current = null;
      setAlert(null);
    }

    const timer = setInterval(poll, 3000);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') poll();
    });
    start();

    return () => {
      cancelled = true;
      clearInterval(timer);
      appState.remove();
      if (socket) {
        socket.off('sos_ended', onEnded);
      }
    };

    function show(data) {
      const next = normalize(data);
      if (isHome || !next || dismissed.current.has(String(next.sosId))
        || String(next.sosId) === String(current.current)) return;
      cacheSOSAlert(next);
      current.current = next.sosId;
      setAlert(next);
      Vibration.vibrate([0, 400, 180, 400, 180, 400]);
    }
  }, [isHome]);

  useEffect(() => {
    if (!alert) return undefined;
    y.setValue(400);
    const animation = Animated.spring(y, {
      toValue: 0, useNativeDriver: true, tension: 60, friction: 11,
    });
    animation.start();
    return () => animation.stop();
  }, [alert, y]);

  if (!alert || isHome) return null;

  function hide() {
    current.current = null;
    Animated.timing(y, { toValue: 400, duration: 180, useNativeDriver: true }).start(() => setAlert(null));
  }

  function dismiss() {
    const id = alert.sosId;
    dismissed.current.add(String(id));
    rememberDismissedSOSAlert(user.current?.id, id, alert.startedAt)
      .catch((error) => console.error('Unable to save SOS dismissal locally', error));
    withdrawFromSOS(id).catch((error) => {
      console.error('Unable to sync SOS dismissal', error);
      Alert.alert(
        'Dismissal not synced',
        'This alert is hidden on this device, but the server could not be notified. Check your connection.'
      );
    });
    hide();
  }

  function respond() {
    const next = alert;
    hide();
    router.push({
      pathname: '/responder-nav',
      params: {
        sosId: String(next.sosId),
        victimLat: String(next.location.lat),
        victimLon: String(next.location.lon),
        victimName: next.victim?.name || '',
      },
    });
  }

  return (
    <Animated.View style={[styles.sheet, { transform: [{ translateY: y }] }]}>
      <Card style={styles.card} tone="danger">
        <Overline style={styles.overline}>Someone needs help</Overline>
        <Text style={styles.title} numberOfLines={1}>
          {alert.victim?.name} · {formatKm(alert.distance)}
        </Text>
        <Text style={styles.message}>{alert.message}</Text>
        <Photo source={getSOSImageSource(alert)} height={100} caption="Emergency alert" />
        <View style={styles.actions}>
          <Button label="I'm on my way" icon="navigate" onPress={respond} />
          <Button label="Dismiss" variant="ghost" onPress={dismiss} />
        </View>
      </Card>
    </Animated.View>
  );
}

const styles = themeStyles(StyleSheet.create({
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 1000, elevation: 1000,
    padding: Space.lg, backgroundColor: Colors.bg,
  },
  card: { gap: Space.sm },
  overline: { color: Colors.danger },
  title: { ...Type.heading, color: Colors.text },
  message: { ...Type.body, color: Colors.muted },
  actions: { gap: Space.sm },
}));
