# SimBridge pairing and live position, iOS simulator review

2027-01-02. iPhone 17 and iPad Pro 11-inch (M5) simulators, iOS 27.2, light appearance, default text size, synthetic plates, against `SimPlate.Host` with `--developer-control` and the fake adapter.

## Inspected

- Not paired, pairing options, no-camera scanner, manual entry with each input error, SimBridge unreachable while pairing.
- QR and manual pairing with the six-digit comparison, then live.
- Aircraft on a calibrated plate, outside the calibrated area, page not calibrated.
- Unpair and its confirmation.
- iPhone only: unreachable and reconnect, revoked and pair again, stale and recovery, simulator disconnected.

## Fixed during review

- The QR scanner did not close after reading a code, so the six digits never showed (seen on iPad).
- On iPhone the last plate tab was clipped beside Library.

## Pending

- The `iphone-light-50` to `87` screenshots were taken before the pairing navigation change and were not retaken.
- Camera scanning, the local network permission prompt, a physical device, VoiceOver.
- Dark appearance, large text sizes, portrait iPad, iPhone landscape.
- iPad: unreachable, revoked, stale and simulator disconnected.
