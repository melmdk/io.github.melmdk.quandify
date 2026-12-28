# Changelog

## [0.1.4] - 2026-12-28

### Changed
- New description for the Homey App Store.

## [0.1.3] - 2026-12-28

### Changed
- The CubicSecure is asked at whole times by the clock: 00, 05, 10 and so on

## [0.1.2] - 2026-12-28

### Added
- CubicSecure: asks for a new report every 5 minutes instead of waiting for the hourly one. The interval is a device setting

### Changed
- A valve that has not confirmed is asked for its position, so a valve that did not move is found out in about 80 seconds

## [0.1.1] - 2026-12-28

Compared with Quandify's and LK's Home Assistant integrations and the full API documentation.

### Fixed
- A leak found by a pressure test stays shown until a test passes; a postponed test no longer hides it
- The first pressure test of a new device starts its flows
- A valve command is only confirmed by a report newer than the command, and goes back to the last known position without one
- A second change of limits no longer undoes the first when the cloud has not caught up
- "forceOpen" is shown as paused leak detection and is not an alarm
- Humidity in tenths of a percent, as LK's CubicDetector sends it
- A new login is used at once, and an old valve warning goes away when the valve moves

## [0.1.0] - 2026-12-28

### Added
- CubicSecure: valve control, leak state, water use, pressure, temperatures, pressure tests and leak limits
- Water Grip, CubicMeter and CubicDetector, from the API documentation; not tested on real devices
- Flow cards for the valve, leaks, pressure tests and alerts
