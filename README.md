# Jarvis TV

A home screen for a Samsung TV (2017 or newer) that runs inside [TizenBrew](https://github.com/reisxd/TizenBrew).

- `app/` - the home screen (ES5, runs in the TV's browser engine).
- `service/keeper.js` - a TizenBrew service on the TV: opens apps, brings the home screen back when an app
  closes, and keeps a connection to the Jarvis TV relay for pairing and remote commands.

Add it in TizenBrew with **Add GitHub Module** and the name `mwb05/jarvis-tv`, then pick it under
**Autolaunch Settings** and **Autolaunch Settings for services**.

No passwords or keys are in this repository. A TV links itself to Jarvis with a 4-digit code shown on screen.
