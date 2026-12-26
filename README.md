![Logo](admin/shuttercontrol.png)
# ioBroker.shuttercontrol



![Number of Installations](http://iobroker.live/badges/shuttercontrol-installed.svg) 
![Number of Installations](http://iobroker.live/badges/shuttercontrol-stable.svg)
[![NPM version](http://img.shields.io/npm/v/iobroker.shuttercontrol.svg)](https://www.npmjs.com/package/iobroker.shuttercontrol)
[![Downloads](https://img.shields.io/npm/dm/iobroker.shuttercontrol.svg)](https://www.npmjs.com/package/iobroker.shuttercontrol)
[![Known Vulnerabilities](https://snyk.io/test/github/simatec/ioBroker.shuttercontrol/badge.svg)](https://snyk.io/test/github/simatec/ioBroker.shuttercontrol)

![Test and Release](https://github.com/simatec/ioBroker.shuttercontrol/workflows/Test%20and%20Release/badge.svg)
[![License](https://img.shields.io/github/license/simatec/ioBroker.shuttercontrol?style=flat)](https://github.com/simatec/ioBroker.shuttercontrol/blob/master/LICENSE)
[![Donate](https://img.shields.io/badge/paypal-donate%20|%20spenden-blue.svg)](https://paypal.me/mk1676)
[![](https://img.shields.io/static/v1?label=Sponsor&message=%E2%9D%A4&logo=GitHub&color=%23fe8e86)](https://github.com/sponsors/simatec)


This adapter uses the service Sentry.io to automatically report exceptions and code errors and new device schemas to me as the developer. More details see below!


**If you like it, please consider a donation:**
  
[![paypal](https://www.paypalobjects.com/en_US/DK/i/btn/btn_donateCC_LG.gif)](https://paypal.me/mk1676)


## shuttercontrol adapter for ioBroker

automatische Rollladensteuerung

[Deutsche Beschreibung hier](https://github.com/simatec/ioBroker.shuttercontrol/wiki/Shuttercontrol-Wiki-Deutsch)

automatic control for shutters

[English Description here](https://github.com/simatec/ioBroker.shuttercontrol/wiki/Shuttercontrol-Wiki-English)


### What is Sentry.io and what is reported to the servers of that company?
Sentry.io is a service for developers to get an overview about errors from their applications. And exactly this is implemented in this adapter.

When the adapter crashes or an other Code error happens, this error message that also appears in the ioBroker log is submitted to Sentry. When you allowed iobroker GmbH to collect diagnostic data then also your installation ID (this is just a unique ID **without** any additional infos about you, email, name or such) is included. This allows Sentry to group errors and show how many unique users are affected by such an error. All of this helps me to provide error free adapters that basically never crashs.


*************************************************************************************************************************************

## Changelog
<!-- ### __WORK IN PROGRESS__ -->
### __WORK IN PROGRESS__
* (Schimi1983) New option "Limit automatic opening during frost": while the frost alarm is active, automatic up drives only go up to the set height, so an iced shutter is not wound into the box (#282)
* (Schimi1983) Golden hour: a shutter opened in the morning no longer closes when the frost alarm ends afterwards (#282)
* (Schimi1983) Sun protection: start and end now also set the position a shutter returns to after an alarm, so the end of a frost alarm no longer moves it to an outdated height (#282)
* (Schimi1983) "Blocking the manu mode for known shutter heights": a shutter moved by hand to a known height stays there when a frost alarm ends (#282)

### 3.0.3 (2026-12-25)
* (simatec) Commands written with ack=false to the switches (`shutters.autoUp`, `autoDown`, `autoSun` and `control.*`) and to the buttons below `control` are now acknowledged with ack=true, also those written while the adapter was stopped (such a button press does not start a drive)
* (simatec) The brightness values for closing and opening with the brightness sensor can be set per shutter in the shutter settings; on the update the global values are taken over into all existing shutters, so they drive as before. A button in the brightness sensor settings applies the global values to all shutters
* (simatec) Update dependabot

### 3.0.2 (2026-12-03)
* (Schimi1983) The sun position is calculated right at the start, so temperature and light changes are handled immediately instead of only after the first 5-minute calculation (#970)
* (Schimi1983) Object names in all adapter languages, `shutters` is a folder now and gets the missing `autoState` / `autoLevel` channels (existing objects are updated on the next start, IDs stay the same) (#972)
* (simatec) Removed the unused message handler of the old admin tab (`sendTo` command `tab`); the React tab reads the shutters directly from the instance object
* (Schimi1983) Sun protection reads a temperature or light sensor that several shutters use only once per run (and again after each drive) instead of once per shutter
* (Schimi1983) Fix the delays between the areas: the sleep and children areas (and the complete down drive) get the delays calculated for the times of the current day (before they got the values of the previous calculation, after a start always 0); the living area recognises a shutter that is already up when the window is open; removed a position check that only ran until the first drive after the start
* (Schimi1983) Documentation: quick start for beginners (4 steps to the first automatic shutter)
* (Schimi1983) State roles according to the ioBroker role list: switches for auto up/down/sun use `switch.enable`, the auto level uses `value.blind`, the auto state uses `text` (some old installations still had `indicator`), the time states in `info` use `text`, elevation and azimuth show the unit °, `shutters.currentStates` is read-only (only the adapter writes it). IDs stay the same, existing objects are updated on start
* (Schimi1983) The runtime states of the shutters are also saved when the adapter stops (a restart right after a drive no longer loses the last automatic action), written once on start instead of every 2 s per shutter and at most once per second while shutters are moving
* (simatec) Fix late down: an open window / door contact is now respected like in the other down drives - the shutter is not closed (or only after the window was closed), unless the lockout protection allows the drive (#796)
* (Schimi1983) The brightness sensor only opens shutters that are closed for the night; during the day it no longer overwrites sun protection, heat protection or manual positions (#794)
* (Schimi1983) Sun protection is faster and lighter: a changed temperature or light sensor only checks the shutters that use it, and the drive delay is only waited after a shutter was really driven. After the end delay, the shutter can move up to about 5 minutes later (next sensor change or sun position check) (#959)
* (Schimi1983) The position to return to after an alarm is only stored when the shutter is really driven down (or held by an alarm), no longer when "in summer not down" or autoDown off skip the drive, and no longer every 5 minutes for shutters of type elevation (#851)
* (simatec) Fix heat protection: when the heat limit was exceeded while the shutter was not driven (e.g. cloudy), the sun protection was lost and the shutter stayed at the sun protection height until the evening (#794)
* (Schimi1983) Errors in background tasks (alarms, sun protection, buttons, astro drives) are logged instead of terminating the adapter (#955)
* (Schimi1983) The object ID for the holiday state (HolidayDP) must match the state ID exactly, a partial ID is no longer recognised (#955)
* (Schimi1983) Fix the close and sun protect buttons of an area: shutters with the "-auto" area are selected by their down area (#954)
* (Schimi1983) Fix the sun protection end delay: an expired delay is reset when it gets bright again, so the next darker phase starts a new delay instead of ending the sun protection at once (#953)
* (simatec) New state info.Xmas: true while the configured christmas period is active (#827)
* (simatec) New switch control.Xmas: christmas mode follows the configured period and can be switched manually (#827)
* (simatec) Fix christmas/summer period check: an end day 31 was shifted in shorter months (e.g. 24.12.-31.12. was active in February)

### 3.0.1 (2026-11-24)
* (Schimi1983) Alarms are only handled when the value of the alarm state really changes; a refresh with the same value no longer drives the shutters back (#939)
* (Schimi1983) If no position was saved before an alarm, the shutter stays where it is when the alarm ends; invalid target levels are never sent to a shutter (#939)
* (simatec) Responsive design of the configuration according to the ioBroker responsive design initiative (cards instead of the table on narrow screens)
* (simatec) New admin tab in React (replaces jsonTab)
* (simatec) Fix reading of latitude/longitude from the system settings (js-controller 7)
* (simatec) Fix crash when no coordinates are configured
* (simatec) Skip the astro calculation when latitude/longitude are missing or invalid
* (simatec) Admin configuration migrated from materialize to jsonConfig (custom React components for the shutter table and the shutter dialog)
* (simatec) Accept latitude/longitude with a decimal comma
* (simatec) Fix the delay of the complete down drive after the intermediate position
* (simatec) Fix the check of the public holiday instance
* (simatec) Backend migrated to TypeScript (src/ → build/)
* (simatec) Use adapter.delay() and adapter.setTimeout() instead of custom sleep functions and plain timers
* (simatec) Fix overlapping runs (e.g. sun protection, alarms, buttons) cancelling each other's wait, which skipped shutters
* (simatec) Fix start-up checks of the control states and the initial brightness state
* (simatec) Cancel the brightness down job on unload
* (simatec) Unused translation helper (axios) removed
* (simatec) i18n files migrated to the short format ({lang}.json)
* (simatec) tsconfig.json added

### 3.0.0 (2026-11-24)
* (simatec) Responsive design of the configuration according to the ioBroker responsive design initiative (cards instead of the table on narrow screens)
* (simatec) New admin tab in React (replaces jsonTab)
* (simatec) Fix reading of latitude/longitude from the system settings (js-controller 7)
* (simatec) Fix crash when no coordinates are configured
* (simatec) Skip the astro calculation when latitude/longitude are missing or invalid
* (simatec) Admin configuration migrated from materialize to jsonConfig (custom React components for the shutter table and the shutter dialog)
* (simatec) Accept latitude/longitude with a decimal comma
* (simatec) Fix the delay of the complete down drive after the intermediate position
* (simatec) Fix the check of the public holiday instance
* (simatec) Backend migrated to TypeScript (src/ → build/)
* (simatec) Use adapter.delay() and adapter.setTimeout() instead of custom sleep functions and plain timers
* (simatec) Fix overlapping runs (e.g. sun protection, alarms, buttons) cancelling each other's wait, which skipped shutters
* (simatec) Fix start-up checks of the control states and the initial brightness state
* (simatec) Cancel the brightness down job on unload
* (simatec) Unused translation helper (axios) removed
* (simatec) i18n files migrated to the short format ({lang}.json)
* (simatec) tsconfig.json added

### 2.1.2 (2026-08-29)
* (simatec) Update dependabot
* (simatec) Fix jsonTab

[Older changelogs can be found there](CHANGELOG_OLD.md)

## License
MIT License

Copyright (c) 2019 - 2026 simatec <shuttercontrol@simateccloud.de>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.