# homebridge-aromadd-bluetooth

[![verified-by-homebridge](https://img.shields.io/badge/homebridge-verified-blueviolet?color=%23491F59&style=flat)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)

Adds a **Spray** switch to Apple Home for Aromadd Bluetooth scent diffusers. Turn it on and the diffuser sprays once, then the switch turns itself off.

The plugin doesn't decide *when* to spray. Use Home app automations for that, for example "when the thermostat fan turns on, turn on Diffuser Spray". See [Spray when the HVAC fan runs](docs/hvac-fan.md) for a suggested setup.

> Early version. Tested protocol: a diffuser reporting model `A6/Pro300_2_SEG`. Other diffusers that use the Aroma-Link protocol (Bluetooth service `FFF0`) may work.

> [!WARNING]
> **This project is actively maintained with agentic AI, and you use it at your own risk.** See [AI disclosure and risk](#ai-disclosure-and-risk).
>
> **It was built and tested mainly on a Raspberry Pi.** If you have problems on another system, that may be why. See [Tested systems](#tested-systems).

## Requirements

- Homebridge 1.8 or later (tested with 2.6), Node 22, 24 or 26
- A computer with Bluetooth in range of the diffuser (see [Tested systems](#tested-systems))
- The Aromadd phone app closed: the diffuser accepts one Bluetooth connection at a time

> **Do you use another plugin with Bluetooth, such as `homebridge-govee`?** On Linux, including the Raspberry Pi, it can break this plugin's connections. See [Bluetooth conflicts](#bluetooth-conflicts-with-other-plugins).

## Tested systems

At launch, this plugin has only been used day to day on one kind of setup: a Raspberry Pi. The commands in this README assume it too.

| System | Tested with a real diffuser |
|---|---|
| Raspberry Pi 3 Model B, Raspberry Pi OS 12 (64-bit), Homebridge's own package | Yes, in Homebridge |
| Mac | Partly: connecting, reading and spraying from scripts, but not in Homebridge |
| Other Raspberry Pi models and other Linux computers | No. They use the same code, through the system's Bluetooth service (BlueZ) |
| Docker, virtual machines and NAS devices | No. The container or virtual machine needs access to the host's Bluetooth |
| Windows | No |

The automated tests run on Linux with a simulated diffuser, so they can't catch problems with real Bluetooth. **The Bluetooth code for Mac and Windows has no automated tests at all**, so an update could break it without anyone noticing.

If something fails on a system that isn't fully tested, the system may be the cause. Please [open an issue](https://github.com/aguynamedjoetoo/homebridge-aromadd-bluetooth/issues) and say what you run it on. Reports that it works help too.

## Install

In the Homebridge UI, open **Plugins**, search for `homebridge-aromadd-bluetooth` and install it. Updates show up there too.

To check the connection, close the Aromadd app, open Homebridge's shell and run the check. `hb-shell` comes with Homebridge's Raspberry Pi image and Linux package. On other systems, use the terminal in the Homebridge UI. Both forms of the check are read-only, so they never spray:

```bash
sudo hb-shell
```

```bash
aromadd-check                  # list nearby Bluetooth names
aromadd-check "NAME"           # connect to one and read it
```

## Settings

All of these can be edited in the Homebridge UI.

| Setting | Default | What it does |
|---|---|---|
| `name` | `Diffuser` | Name in Apple Home |
| `bluetoothName` | required | Name the diffuser broadcasts |
| `spraySeconds` | `7` | Length of a triggered spray, 5 to 120. Scheduled sprays keep their own length |
| `cooldownMinutes` | `0` | Ignore triggers that come sooner than this after the last spray |
| `scheduleMode` | `app` | `app`: keep the schedule set in the Aromadd app. `off`: spray only when triggered. `custom`: use `schedule` |
| `schedule` | 09:00 to 21:00, 7s every 300s | `start`, `end`, `spraySeconds`, `pauseSeconds`. Applies every day |

```json
{
  "platform": "AromaddDiffuser",
  "name": "Aromadd Diffuser",
  "diffusers": [
    {
      "name": "Living Room Diffuser",
      "bluetoothName": "NAME",
      "spraySeconds": 7,
      "cooldownMinutes": 10,
      "scheduleMode": "off"
    }
  ]
}
```

## How it works

These diffusers have no known "spray now" command. Saving a schedule while the diffuser is on restarts its spray cycle, and a cycle starts with a spray. The plugin uses that:

- **During a scheduled window** it saves today's schedule back, unchanged if the lengths match. If `spraySeconds` differs from the schedule's own length, it changes the length, sprays, and puts your schedule back when the next scheduled spray is due. If Homebridge stops in between, it puts it back at the next start, which can cause one spray.
- **At any other time** it saves a temporary slot, lets it spray once, then puts today's schedule back.

It never sends power commands, so there's no power cycle, and a diffuser that is switched off is left alone.

With `off` or `custom`, your own schedule is saved in the Homebridge storage folder first (`aromadd-<id>.json`) and is written back when you return to `app`. Switch back to `app` and restart Homebridge **before** uninstalling the plugin. Changing the schedule mode can cause one spray.

## Troubleshooting

Start with `aromadd-check "NAME"`, which never sprays. See [Install](#install) for how to run it.

### Bluetooth conflicts with other plugins

**Signs:** on Linux, sprays or `aromadd-check` fail some or most of the time, with errors like these:

- `the connection dropped before it was ready`
- `the connection dropped right away`
- `le-connection-abort-by-local`

**Cause:** some plugins open the Bluetooth adapter directly instead of going through the system's Bluetooth service. They then send their own requests on this plugin's connections, and the system drops the connection. `homebridge-govee` 11.42.0 is known to do this, and other plugins that use the `noble` library may too.

**Find the plugin:** this lists other plugins that include `noble`. The path is for Homebridge's Raspberry Pi image and Linux package, so change it if your plugins are somewhere else:

```bash
find /var/lib/homebridge/node_modules -type d -name noble -not -path "*/homebridge-aromadd-bluetooth/*"
```

**Fix:** turn off Bluetooth in the other plugin, then restart Homebridge. For Govee, turn on **Disable BLE** in its settings (`"bleDisable": true`). Govee devices that work over Wi-Fi or the cloud keep working, but any that only use Bluetooth will stop.

If you need Bluetooth in both plugins, run one of them on a different computer. This plugin retries for about a minute, which helps with an occasional failure but isn't enough for a conflict.

### Bluetooth permission

If the error says this user is not allowed to use Bluetooth, your Linux system limits it to a group, usually `bluetooth`. Raspberry Pi OS doesn't. Add the user Homebridge runs as (`homebridge` with Homebridge's Linux package), then restart Homebridge:

```bash
sudo usermod -aG bluetooth homebridge
```

On a Mac, macOS stops programs that use Bluetooth without permission. Allow the app that runs Homebridge, such as Terminal, in **System Settings > Privacy & Security > Bluetooth**.

### Other problems

- **You're not using a Raspberry Pi:** see [Tested systems](#tested-systems). The problem may be specific to your system.
- **`Bluetooth service unavailable` or `no Bluetooth adapter found`:** on Linux, Homebridge can't reach the system's Bluetooth service (BlueZ) or an adapter. In Docker or a virtual machine, this usually means it has no access to the host's Bluetooth.
- **`"<name>" not found`:** check the spelling of `bluetoothName`, close the Aromadd app on every phone, and move closer. If the diffuser still isn't listed by `aromadd-check`, restart it.
- **"the diffuser is switched off, so it was left alone":** turn the diffuser on. The plugin never does that for you.

## Security

The diffuser is found by its Bluetooth name, and the plugin uses no pairing or PIN. Someone within Bluetooth range could imitate your diffuser or control it directly. The plugin can't prevent that.

## AI disclosure and risk

This project is actively maintained with agentic AI. AI agents write and change the code, tests and documentation, and prepare releases, directed by a human maintainer. Not every line has been reviewed by a person, and new versions are published automatically once the automated tests pass.

The plugin controls a physical device in your home: it can make it spray, and it changes the spray schedule stored on it. It comes as is, with no warranty of any kind. **By installing or using it, you accept all risk yourself.** Try it while you're there before you automate it.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). To run the latest code from this repository on a computer that uses Homebridge's Raspberry Pi image or Linux package, clone it there and run `scripts/pi-sync.sh`. It installs the current branch and restarts Homebridge.

## License

[MIT](LICENSE)

## Credits

Protocol details come from [adortbudak/Aromadd](https://github.com/adortbudak/Aromadd), [hillcraft-sc/MyDiffuser](https://github.com/hillcraft-sc/MyDiffuser) and [mr-sparks/scent-assistant](https://github.com/mr-sparks/scent-assistant). Not affiliated with Aromadd.
