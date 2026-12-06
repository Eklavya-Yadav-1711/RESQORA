// Scaffolding only. These contracts deliberately do not claim functionality.
export const futureCapabilities = {
  offlineChat: { status: 'planned', next: 'Add validated chat packets and local acknowledgements' },
  synchronization: { status: 'planned', next: 'Sync persisted outbox records after authenticated reconnect' },
  media: { status: 'planned', next: 'Chunk small media with integrity checks and resumable state' },
  relay: { status: 'planned', next: 'Add bounded hop routing and relay deduplication' },
  backgroundReliability: { status: 'planned', next: 'Verify platform-specific background execution limits' },
};
