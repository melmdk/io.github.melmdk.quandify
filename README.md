# Quandify Water for Homey

> **Unofficial community app.** Not made, supported or endorsed by Quandify.
> Names and logos belong to their owners and are used only to show what the app works with.

Unofficial [Homey](https://homey.app) app for Quandify water devices, using the [Quandify API](https://api.quandify.com/docs).

| Device | In Homey |
|---|---|
| **CubicSecure** | Open and close the water, leak, water use, pressure, temperatures, pressure tests, leak limits |
| **Water Grip** | Leak, water use, temperature, signal, battery when the device reports it |
| **CubicMeter** | Leak, water use, temperatures, low battery |
| **CubicDetector** | Water alarm, temperature, humidity, battery when the device reports it |

**Tested on real hardware: data from a CubicSecure (hardware version 4) only.** The other models are built from the
API documentation and Quandify's public code. If a value is missing, the app log names the fields it does not know
(names only, no values): please open an issue with that line.

## Good to know

- The devices report at once when they find a leak, and otherwise about once an hour (the CubicDetector once a day).
  The app asks a CubicSecure for a new report every 5 minutes, at 00, 05, 10 and so on; change this or turn it off in the device settings.
- The app needs the internet and your Quandify login. The devices have no local control.
- **The valve:** Homey shows the new position at once and a notice until the valve itself confirms it. If it does not,
  the position goes back and "The valve did not react" starts. The app never opens or closes the valve by itself.
- The valve has no quick action on the device tile, so a stray tap does not cut the water.
- **Pressure tests:** "A pressure test found a leak" starts at once. The water alarm follows Quandify's own state,
  which waits for the delay in the device settings (46 hours on the tested device).
- Limits are sent to the device as a complete set, read from Quandify just before.
- Left out on purpose: factory reset, Wi-Fi reset, firmware update, pipe type and turning leak detection off.
  Leak limits of the CubicMeter are not in the app, as its present limits could not be checked.

## Installation

```bash
git clone https://github.com/melmdk/io.github.melmdk.quandify.git
cd io.github.melmdk.quandify
npm install
npx homey app install
```

Then add a device in Homey, choose the model, and log in with your Quandify e-mail address and password. The login is
stored in the app's settings on your Homey and sent to Quandify only.

## Development

`npm test`, `npm run lint`, `npx homey app validate --level verified`

## Licence

GPL-3.0. The drawings are made for this app. Quandify, CubicSecure, CubicMeter, CubicDetector and Water Grip are names
of Quandify AB.

## Pictures

Front picture: [Pexels](https://www.pexels.com/photo/stainless-faucet-861414/), used under the [Pexels License](https://www.pexels.com/license/).
The device pictures are our own drawings.
