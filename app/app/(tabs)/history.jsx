import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, SectionList, RefreshControl, ActivityIndicator, Pressable,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { getHistory, getReceivedSOSHistory, getSOSImageSource } from '../../services/api';
import { formatDay, formatDuration, formatTime } from '../../services/format';
import { Avatar, Button, Card, EmptyState, Overline, Pill, Screen } from '../../components/ui';
import ConnectionBanner from '../../components/ConnectionBanner';
import Photo from '../../components/Photo';
import { Colors, Space, Radius, Type, themeStyles, useTheme } from '../../theme';

export default function History() {
  useTheme();
  const router = useRouter();
  const [sections, setSections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [total, setTotal] = useState(0);
  const [received, setReceived] = useState([]);
  const [receivedError, setReceivedError] = useState('');
  const [view, setView] = useState('sent');

  const load = useCallback(async () => {
    try {
      const data = await getHistory();
      const events = Array.isArray(data.history)
        ? data.history.map((event) => ({
            ...event,
            responders: Array.isArray(event.responders)
              ? event.responders
              : Array.isArray(event.sos_responders) ? event.sos_responders : [],
          }))
        : [];
      setTotal(events.length);

      const groups = new Map();
      events.forEach((event) => {
        const day = formatDay(event.started_at);
        if (!groups.has(day)) groups.set(day, []);
        groups.get(day).push(event);
      });
      setSections([...groups].map(([title, data]) => ({ title, data })));
    } catch {}

    try {
      const data = await getReceivedSOSHistory();
      const alerts = Array.isArray(data.alerts) ? data.alerts : [];
      setReceived(alerts);
      setReceivedError('');
    } catch {
      setReceivedError('Could not load received SOS alerts. Pull down to try again.');
    }
  }, []);

  useEffect(() => { load().finally(() => setLoading(false)); }, [load]);

  // Coming back to this tab should not show a stale "Active" row.
  useFocusEffect(React.useCallback(() => { load(); }, [load]));

  async function onRefresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  if (loading) {
    return (
      <Screen>
        <View style={styles.center}>
          <ActivityIndicator color={Colors.danger} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ConnectionBanner />
        <View style={styles.head}>
          <Text style={styles.title}>History</Text>
          {(view === 'sent' ? total : received.length) > 0
            && <Text style={styles.count}>{view === 'sent' ? total : received.length}</Text>}
        </View>

        <View style={styles.switcher}>
          <Pressable
            onPress={() => setView('sent')}
            accessibilityRole="tab"
            accessibilityState={{ selected: view === 'sent' }}
            style={[styles.switchTab, view === 'sent' && styles.switchTabSelected]}
          >
            <Text style={[styles.switchText, view === 'sent' && styles.switchTextSelected]}>Sent SOS</Text>
          </Pressable>
          <Pressable
            onPress={() => setView('received')}
            accessibilityRole="tab"
            accessibilityState={{ selected: view === 'received' }}
            style={[styles.switchTab, view === 'received' && styles.switchTabSelected]}
          >
            <Text style={[styles.switchText, view === 'received' && styles.switchTextSelected]}>Received SOS</Text>
          </Pressable>
        </View>

        <SectionList
          sections={view === 'sent' ? sections : groupReceived(received)}
          keyExtractor={(item) => String(view === 'sent' ? item.id : item.sosId)}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.danger} />
          }
          renderSectionHeader={({ section }) => (
            <Overline style={styles.day}>{section.title}</Overline>
          )}
          renderItem={({ item }) => (
            view === 'sent'
              ? (
                <Event
                  event={item}
                  onPress={item.status === 'active'
                    ? () => router.push({
                        pathname: '/sos-active',
                        params: {
                          sosId: String(item.id),
                          startedAt: item.started_at || '',
                          alertedCount: String(responderCount(item)),
                        },
                      })
                    : undefined}
                />
              )
              : (
                <ReceivedAlert
                  alert={item}
                  onJoin={() => router.push({
                    pathname: '/responder-nav',
                    params: {
                      sosId: String(item.sosId),
                      victimLat: String(item.location?.lat ?? ''),
                      victimLon: String(item.location?.lon ?? ''),
                      victimName: item.victim?.name || 'Someone nearby',
                    },
                  })}
                />
              )
          )}
          ListEmptyComponent={
            receivedError && view === 'received'
              ? <Text style={styles.error}>{receivedError}</Text>
              : (
                <EmptyState
                  icon={view === 'sent' ? 'time-outline' : 'notifications-outline'}
                  title={view === 'sent' ? 'No emergencies yet' : 'No received SOS alerts'}
                  body={view === 'sent'
                    ? 'Every SOS you send is kept here — time, message, photo and who came.'
                    : 'SOS alerts sent to you appear here. You can join while an alert is still active, up to 24 hours after it started.'}
                />
              )
          }
        />
      </SafeAreaView>
    </Screen>
  );
}

function groupReceived(alerts) {
  const groups = new Map();
  alerts.forEach((alert) => {
    const day = formatDay(alert.startedAt);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(alert);
  });
  return [...groups].map(([title, data]) => ({ title, data }));
}

function responderCount(event) {
  return Array.isArray(event.responders)
    ? event.responders.length
    : Array.isArray(event.sos_responders) ? event.sos_responders.length : 0;
}

const Event = React.memo(function Event({ event, onPress }) {
  useTheme();
  const resolved = event.status !== 'active';
  const responders = Array.isArray(event.responders) ? event.responders : [];
  const duration = formatDuration(event.started_at, event.ended_at);
  const photo = getSOSImageSource(event);

  const card = (
    <Card style={styles.event}>
      <View style={[styles.spine, { backgroundColor: resolved ? Colors.safe : Colors.danger }]} />

      <View style={styles.eventBody}>
        <View style={styles.eventTop}>
          <Pill
            label={resolved ? 'Resolved' : 'Active'}
            tone={resolved ? 'safe' : 'danger'}
            icon={resolved ? 'checkmark-circle' : 'radio'}
          />
          <Text style={styles.time}>{formatTime(event.started_at)}</Text>
        </View>

        {onPress && (
          <View style={styles.resume}>
            <Ionicons name="arrow-forward-circle" size={16} color={Colors.danger} />
            <Text style={styles.resumeText}>Still running — tap to open it</Text>
          </View>
        )}

        <Text style={styles.message} numberOfLines={2}>“{event.message}”</Text>

        <Photo
          source={photo}
          height={150}
          caption={formatTime(event.started_at)}
          accessibilityLabel="Photo shared with this alert"
        />

        <View style={styles.meta}>
          {duration && <Text style={styles.metaText}>{duration}</Text>}
          <Text style={styles.metaText}>
            {responders.length === 0
              ? 'Nobody responded'
              : `${responders.length} came to help`}
          </Text>
        </View>

          {responders.length > 0 && (
          <View style={styles.people}>
              {responders.map((r) => (
              <View key={r.id} style={styles.person}>
                <Avatar name={r.name} size={26} />
                <Text style={styles.personName} numberOfLines={1}>{r.name}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </Card>
  );

  if (!onPress) return card;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Open this active emergency"
      style={({ pressed }) => pressed && { opacity: 0.75 }}
    >
      {card}
    </Pressable>
  );
});

const ReceivedAlert = React.memo(function ReceivedAlert({ alert, onJoin }) {
  useTheme();
  const isActive = alert.active;
  const canJoin = isActive;
  const actionLabel = alert.responderStatus === 'responding' ? 'Continue' : 'Join SOS';
  const photo = getSOSImageSource(alert);

  return (
    <Card style={styles.event}>
      <View style={[styles.spine, { backgroundColor: isActive ? Colors.danger : Colors.subtle }]} />
      <View style={styles.eventBody}>
        <View style={styles.eventTop}>
          <Pill
            label={isActive ? 'Active' : 'Ended'}
            tone={isActive ? 'danger' : 'neutral'}
            icon={isActive ? 'radio' : 'time-outline'}
          />
          <Text style={styles.time}>{formatTime(alert.startedAt)}</Text>
        </View>
        <Text style={styles.receivedFrom}>From {alert.victim?.name || 'Someone nearby'}</Text>
        <Text style={styles.message} numberOfLines={3}>“{alert.message}”</Text>
        <Photo
          source={photo}
          height={150}
          caption={formatTime(alert.startedAt)}
          accessibilityLabel="Photo shared with this alert"
        />
        <Text style={styles.metaText}>
          {alert.responderStatus === 'withdrawn'
            ? isActive ? 'You dismissed this alert. You can still rejoin while it is active.' : 'You dismissed this alert'
            : alert.responderStatus === 'arrived'
              ? 'You marked yourself as arrived'
              : alert.responderStatus === 'responding'
                ? 'You joined this alert'
                : 'You were alerted to this SOS'}
        </Text>
        {canJoin && (
          <Button
            label={actionLabel}
            icon="arrow-forward"
            onPress={onJoin}
            accessibilityHint="Open this active SOS and join the response"
          />
        )}
      </View>
    </Card>
  );
});

const styles = themeStyles(StyleSheet.create({
  safe: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  head: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Space.xl, paddingTop: Space.md, paddingBottom: Space.lg,
  },
  title: { ...Type.title, color: Colors.text },
  count: { ...Type.label, color: Colors.subtle },
  switcher: {
    flexDirection: 'row', marginHorizontal: Space.xl, marginBottom: Space.md,
    padding: 4, borderRadius: Radius.pill, backgroundColor: Colors.elevated,
  },
  switchTab: {
    flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center',
    borderRadius: Radius.pill,
  },
  switchTabSelected: { backgroundColor: Colors.surface },
  switchText: { ...Type.label, color: Colors.subtle },
  switchTextSelected: { color: Colors.text },

  list: { paddingHorizontal: Space.xl, paddingBottom: Space.xxl },
  day: { marginTop: Space.lg, marginBottom: Space.md },

  event: { flexDirection: 'row', padding: 0, overflow: 'hidden', marginBottom: Space.md },
  spine: { width: 3 },
  eventBody: { flex: 1, padding: Space.lg, gap: Space.md },
  eventTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  time: { ...Type.caption, color: Colors.subtle },
  message: { ...Type.body, color: Colors.text },
  resume: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  resumeText: { ...Type.label, color: Colors.danger },
  receivedFrom: { ...Type.label, color: Colors.text },
  error: { ...Type.body, color: Colors.danger, paddingVertical: Space.lg },
  meta: { flexDirection: 'row', gap: Space.lg, flexWrap: 'wrap' },
  metaText: { ...Type.caption, color: Colors.muted },
  people: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  person: {
    flexDirection: 'row', alignItems: 'center', gap: Space.sm,
    backgroundColor: Colors.elevated, borderRadius: Radius.pill,
    paddingLeft: 4, paddingRight: Space.md, paddingVertical: 4,
  },
  personName: { ...Type.caption, color: Colors.text, maxWidth: 120 },
}));
