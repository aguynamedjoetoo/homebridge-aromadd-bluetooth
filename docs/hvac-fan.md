# Spray when the HVAC fan runs

This guide pairs the diffuser with a thermostat's fan in Apple Home, so the scent is sprayed while air is moving through the house. It uses Home app automations only. The plugin has no thermostat settings.

> This is a suggested setup, not a fully tested recipe. The plugin's behavior described here comes from its code. Fan behavior varies between thermostats, so [check yours](#before-you-start) and be there for the first few runs.

## Before you start

You need:

- the diffuser's **Spray** switch working in Apple Home
- a thermostat whose fan appears in Apple Home as something an automation can use, such as a fan or a switch
- a [home hub](https://support.apple.com/en-us/102313), such as a HomePod or Apple TV

Then find out what your fan accessory does. Thermostats and their plugins differ:

| Check | Why it matters |
|---|---|
| Does it turn on in Apple Home when heating or cooling starts by itself? | Some show whether the fan is really running. Others only show the fan setting, so heating or cooling won't trigger a spray |
| What does turning it on do? | It may run the fan for a fixed time, or hold it on until something turns it off |
| What does turning it off do while heating or cooling is running? | The fan usually keeps running, and Apple Home may show it off, then on again |

## Suggested setup: the fan triggers the spray

Use one direction only: **the fan turns on, then the diffuser sprays.** Menu names below are from Apple's [guide to automations](https://support.apple.com/en-us/102313) and can vary by version.

### 1. Set a cooldown

HVAC systems can start many times a day, and each start can trigger a spray. In the plugin settings, set `cooldownMinutes` for the diffuser. 30 is a reasonable first try. Restart Homebridge afterward.

The cooldown counts from the last spray triggered through the plugin. It doesn't count the diffuser's own scheduled sprays, and it starts over when Homebridge restarts.

### 2. Spray when the fan turns on

1. In the Home app, tap **Add**, then **Add Automation**.
2. Choose **An Accessory is Controlled** and select the thermostat's fan.
3. Choose **Turns On**. Limit the time of day here if you don't want sprays at night.
4. Select the diffuser's **Spray** switch and set it to turn on.

The switch turns itself off after the spray, so it doesn't need a **Turn Off** time.

### 3. Optional: add scent when the HVAC is idle

Heating and cooling may not run for hours in mild weather. To spray then too, start the fan at set times:

1. Add an automation and choose **A Time of Day Occurs**.
2. Select the thermostat's fan and set it to turn on.
3. Set **Turn Off** to a few minutes, shorter than the cooldown.

Don't add the Spray switch here. The fan turning on triggers the automation from step 2. Repeat for each time you want.

If heating or cooling is running when the fan is turned off, Apple Home may show the fan off, then on again. That can count as a new trigger, which is why the cooldown should be longer than the **Turn Off** time.

### 4. Optional: stop the diffuser's own schedule

The diffuser also sprays on the schedule stored on it, whether or not the fan is running. If you only want sprays with the fan, turn off that schedule in the Aromadd app, then close the app. Leave the diffuser itself switched on, because the plugin doesn't spray when it's off.

The plugin's `scheduleMode: "off"` is meant to do the same, but it hasn't been tested on a real diffuser yet. Changing it can cause one spray.

## Avoid automations in both directions

It's tempting to add the reverse too: when Spray turns on, turn on the fan, then turn it off a few minutes later. Together, the two automations can loop while heating or cooling is running:

1. The fan turns on, which triggers Spray.
2. Spray turns the fan on, with a timed turn-off.
3. The timer turns the fan off in Apple Home, but the HVAC keeps it running.
4. The thermostat reports that the fan is on, and Apple Home sees it turn on again. Back to step 1.

Whether this happens depends on how your thermostat reports its fan. A cooldown limits the sprays but doesn't stop the loop: when a trigger is skipped, the Spray switch still turns on briefly, which is enough to trigger the fan automation.

If you'd rather have the spray start the fan, use only that direction and remove the automation from step 2.

## What to expect

- **Spraying by hand doesn't start the fan.** Turn the fan on instead, and the spray follows.
- **Turning the fan on doesn't always spray.** Nothing happens if Apple Home already shows it as on, or if the time of day is excluded. During the cooldown, the trigger is skipped.
- **The diffuser's own scheduled sprays don't appear in Apple Home.** They don't turn on the Spray switch, so they can't trigger automations.

## If it doesn't work

- **No spray when heating or cooling starts:** open the fan in Apple Home while air is blowing. If it shows as off, your thermostat only reports the fan setting, and this trigger can't work for automatic heating or cooling. The timed automations in step 3 still can.
- **The Spray switch turns on but nothing sprays:** look in the Homebridge log. It says when a trigger was skipped by the cooldown, when the diffuser is switched off, and when the connection failed. See [Troubleshooting](../README.md#troubleshooting).
- **Too many sprays:** raise `cooldownMinutes`, look for a second automation that turns the fan on, and check the schedule in the Aromadd app.
