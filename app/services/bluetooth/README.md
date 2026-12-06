# RESQORA Bluetooth foundation

The first milestone uses a versioned SOS packet over the `SERVICE_UUID` GATT
service. `bleTransport.js` owns central scanning, connection, and chunked
write-with-response delivery; packet validation and local persistence remain
independent of the native library. Frames fit the default 20-byte ATT payload
so transfer does not depend on optional MTU negotiation.

`react-native-ble-plx` requires a custom development build and does not provide
phone peripheral support. Android SOS receiving is therefore provided by the
`react-native-ble-peripheral` adapter and only works while the receiving
Android app is open on its Bluetooth screen. The receiver persists validated
packets locally before presenting them. A successful GATT write only confirms
the write operation, not that the receiving app persisted or forwarded the
SOS. iOS peripheral receiving, background delivery, and multi-hop relaying are
not supported. Expo Go and web are not supported.

Future chat, media, relay, and background synchronization work must use the
same transport boundary and must not bypass packet validation or local
idempotency.
