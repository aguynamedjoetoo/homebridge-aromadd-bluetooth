# homebridge-aromadd-bluetooth

Homebridge plugin that adds a Spray switch for Aromadd Bluetooth diffusers. User docs are in `README.md`. Notes about your own setup go in `CLAUDE.local.md`, which git ignores.

## Rules
- **Never send anything that could cause a spray (any `57` set command, including power, fan and schedule writes) without asking the user first.** `52` reads and passive listening are fine.
- The diffuser takes one Bluetooth connection at a time, so close the Aromadd phone app first.
- Keep the plugin generic: no personal details, several diffusers, everything in settings.
- No trigger logic (thermostats and so on) in the plugin. Triggers are Apple Home automations.
- No power cycling to spray: it beeps.
- Anyone nearby can imitate a diffuser, so treat Bluetooth data as untrusted: limit its size and clean names before printing them.

## Commands
- `npm test`: offline tests with a simulated diffuser
- `node bin/check.js [name]`: read-only check of a real diffuser (`aromadd-check` on the Pi)
- `scripts/test-install.sh`: installs the package normally and loads it in Homebridge, no Bluetooth
- `scripts/pi-sync.sh`: run on the Pi, in a clone of this repository, to install the latest version

## Releases (`.github/workflows/ci.yml`)
- Every push to `main` or `beta` and every pull request is tested on Node 22, 24 and 26, on Linux (x64 and arm64).
- When tests pass on `main` or `beta`, semantic-release publishes to npm and creates a GitHub release. `fix:` and `feat:` commits release, others don't, so **a `fix:` or `feat:` on `main` reaches every user**. Try risky Bluetooth changes on `beta` and a real diffuser first.
- Publishing uses npm trusted publishing, so there is no token. npm knows the workflow by its file name: don't rename it.
- Pull requests are squash merged, so the title is the commit message that decides the release. `pr-title.yml` checks it.
- Versions started at 0.0.1. A breaking change (`!`) goes straight to 1.0.0, so don't use it lightly.
- The release job is skipped in private copies of the repository.
- The release job commits the new version to the branch, because Homebridge's verification needs `package.json` on GitHub to match npm. So branch rules on `main` must not require pull requests, or the release fails before it publishes.
- Verification requirements: https://github.com/homebridge/plugins/wiki/Verified-Plugins. The automatic checks are in `src/plugin-checks` of `homebridge/plugins`.
- **Never publish builds of pull requests**, and never add `pull_request_target` or secrets to jobs that run their code. Betas come only from the `beta` branch.
- The release job uses the GitHub environment `npm`, limited to `main` and `beta`. The trusted publisher on npm must name that environment too.
- Release tools are pinned in `.github/release`, apart from the plugin's dependencies.

## Bluetooth conflict with other plugins (check this first when connections fail)
Another process on the same Linux machine with a raw HCI socket (noble's default mode) breaks our connections. `homebridge-govee` 11.42.0 does this.
- **Why:** it sees every new connection on the adapter and sends its own MTU request (256) on ours. If that goes first, bluetoothd logs "Received unexpected ATT response" and drops the link. It's a race, so it's intermittent.
- **Symptoms:** `the connection dropped before it was ready` (BlueZ says services are resolved but lists none), `the connection dropped right away`, or `le-connection-abort-by-local`. Raw BlueZ D-Bus calls without our plugin failed too, 14 of 16 times.
- **Diagnose on the Pi:** `cat /proc/net/hci`. Rows with a `User` other than 0 are raw sockets held by something other than bluetoothd. README has a command to find the plugin.
- **Fix:** turn off Bluetooth in the other plugin (`bleDisable: true` for Govee). In one test, connections went from 1 of 2, with 12 retries, to 12 of 12 with none.
- **Mitigation in our code:** `connectWithRetry` retries for about a minute, but only while nothing except reads was sent. It isn't enough on its own.
- Our plugin uses BlueZ over D-Bus on Linux so that it doesn't do this to others. Don't switch it to noble's default mode.
- The odd single `le-connection-abort-by-local` still happens without a conflict; a retry handles it.

## Design notes
- `lib/client.js` picks a backend. Linux: `lib/bluez.js`, BlueZ over D-Bus with `dbus-native` (Homebridge 2 uses it too), no native code. macOS and Windows: `lib/native.js`, noble.
- noble is an optional dependency and must stay one. On Linux its prebuilt file is an empty stub that can't load, so its install step compiles a small stub, which fails without build tools. As an optional dependency, that failure is ignored.
- Don't go back to `dbus-next`: it's unmaintained and pulls in `usocket`, an old node-gyp and `request`, with dozens of security alerts that users get too. npm `overrides` only work in this repository, not for people who install the plugin. noble lists `dbus-next` as an optional peer, so npm doesn't install it.
- The Homebridge service can run as a numeric user ID instead of `homebridge`; `pi-sync.sh` handles both.
- A triggered spray inside a scheduled window whose length differs from `spraySeconds` changes the running slot, and today's schedule goes back only when its next spray is due. Putting it back restarts the cycle, so doing it right away would add a spray.
- Temporary slots are saved to `aromadd-<id>.json` before they are written, so an interrupted spray can still be undone.

## Test gap: macOS and Windows
No automated test runs `lib/native.js`. A macOS job was removed on purpose: it only repeated the simulated tests, and waiting for a Mac runner held up releases. Bring it back only with tests that use `lib/native.js`. Until then, check changes to it by hand on a Mac with `node bin/check.js [name]`.

## Status
- [x] Works on a real diffuser (model `A6/Pro300_2_SEG`): spray during a scheduled window, and outside it with a temporary slot
- [ ] Not tested on a real diffuser (MAY SPRAY, ask first): `scheduleMode` `off` and `custom`
- [ ] Only used in Homebridge on a Raspberry Pi 3 Model B. macOS worked from scripts; other Linux, Docker and Windows are untested. Keep "Tested systems" in the README current

## Protocol
Service `FFF0`: write to `FFF2`, replies arrive in chunks on `FFF1`.
Frame: `A5 AA AC | XOR(payload) | payload | C5 CC CA`
- Reads: `52 01` PIN + name, `02` clock (last byte weekday, 1 = Mon), `03` fan, `08` power, `09` phase, `0c` Wi-Fi MAC, `0d` model/firmware/serial, `15` schedule. Unsupported ones reply "NACK". Wait for each reply before the next read, or replies get lost.
- Sets are acknowledged with `57 <cmd> 41 43 4b` ("ACK"): power `57 08 01`/`00`, fan `57 03 10`/`00` (fan not confirmed here), schedule `57 16 <day mask, bit0 = Mon> <5 x 9-byte slots>`
- Slot: start h, m, end h, m, flag, spray secs (BE16), pause secs (BE16). Flag `11` enabled, `10` disabled: low nibble = enabled, high nibble unknown.
- Spray report `53 09 <phase> <spray BE16> <pause BE16> <start h m> <end h m> <enabled>`, sent on each phase change: 0 idle, 1 spraying, 2 paused. Reading `52 09` gives the same fields, with the pause counting down. While idle it can show 00:00-23:59 instead of the enabled slot; trust `52 15`.
- No "spray now" command is known. Saving a schedule while on starts a fresh cycle, which begins with a spray about 0.3s later and doesn't beep.

Sources: github.com/adortbudak/Aromadd, github.com/hillcraft-sc/MyDiffuser, github.com/mr-sparks/scent-assistant
