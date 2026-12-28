# Changelog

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
