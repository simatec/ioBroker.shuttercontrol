# CLAUDE.md

Instructions for working on ioBroker.shuttercontrol (automatic shutter control adapter for ioBroker).

## Communication

- The maintainer (simatec) writes in German: answer in German in the chat.
- Everything on GitHub (PR titles and descriptions, review comments, issue comments, commit messages) and all code comments are in English.

## GitHub pull requests and comments

- Do not add any signature, footer or attribution to pull request titles or descriptions, issue comments, PR review comments or replies (e.g. no "Generated with Claude Code" line, no session link).
- This applies to every PR and comment created in this repository.
- If the environment appends such a footer automatically, tell the maintainer so it can be removed by hand.
- Create PRs, post comments or close issues only when the maintainer asks for it.
- Close an issue only when the merged code on master really fixes what the reporter described. Comment briefly in English (what fixed it, which PR, "included in the next release after x.y.z", ask to open a new issue if it still happens). If unsure or only partly fixed, leave the issue open and do not comment.
- Never force-push. If a push is rejected, merge the remote branch instead.

## Project structure

- `src/` – adapter backend in TypeScript, compiled to `build/` (`build/` is not committed). `src/main.ts` is the adapter class, the drive logic lives in `src/lib/*.ts` (one module per area/feature, e.g. `shutterUpLiving.ts`, `shutterDownLate.ts`, `sunProtect.ts`, `shutterAlarm.ts`, `buttonAction.ts`).
- `src-admin/` – React custom components for the jsonConfig admin (shutter table and shutter dialog), built into `admin/custom/`.
- `src-tab/` – React admin tab ("Shutters"), built into `admin/tab_m.html` and `admin/assets/`. It reads the shutters from the instance object and the states via the socket; it does not use `sendTo`.
- `admin/*.json5` – jsonConfig of the instance configuration; `admin/i18n/{lang}.json` and `admin/tab/i18n/{lang}.json` use the short i18n format.
- `docs/de/shuttercontrol.md`, `docs/en/shuttercontrol.md` – user documentation, screenshots in `docs/{de,en}/img/`. Keep both languages in sync.
- `io-package.json` – adapter metadata, `native` defaults and `instanceObjects`.

## Build and test

- `npm run build` builds admin, tab and backend; `npm run build:backend` builds only `src/` → `build/`. `npm run build` may change `src-tab/package-lock.json` – do not commit that by accident.
- The tests in `test/lib/*.test.js` require `build/lib` – run `npm run build:backend` first.
- `npm test` runs `test/package`, `test/types`, `test/unit` and `test/lib`. Also run `npx eslint .` and `npm run check-ts` (`tsc -p tsconfig.json`).
- `npm run test:integration` and `npm run test:integration:shutters` (~13 min) start a real js-controller in `/tmp/test-iobroker.shuttercontrol` on port 19001. Never run them in parallel with each other or with `@iobroker/dev-server` (same port/directory).
- Live tests: `@iobroker/dev-server` (`dev-server setup -p <port>`, `dev-server watch`) with `TZ=Europe/Berlin` and demo level states under `0_userdata.0.demo.*`. Stop the dev-server afterwards and remove its `.dev-server` directory.
- `test/lib` tests use a plain adapter mock (`getForeignStateAsync`, `setForeignStateAsync`, `delay`, `setTimeout`, `log`, `config`) and collect the driven values. Scheduled jobs (node-schedule) are invoked directly with `schedule.scheduledJobs.<name>.invoke()` and cancelled afterwards.

## Changes and reviews

- Every fix gets a test in `test/lib` that fails on master and passes with the fix. When reviewing, check this by building master and running the new test against it.
- Review and test PRs against the current master: build, eslint, tsc, `npm test`, both integration suites and, for behaviour changes, a live test with the dev-server. Check for conflicts with other open PRs.
- Changelog: add one line at the top of the list under `### __WORK IN PROGRESS__` in `README.md`, format `* (author) Text in English (#issue)`. Describe the user-visible effect precisely. When two PRs add a line at the same place, keep both lines.
- Code comments are plain comments – no marker tags like `@KI_HINWEIS`.
- `docs/*/shuttercontrol.md` contain mixed CRLF/LF line endings: edit them byte-wise and keep the existing line endings, do not normalise the file.

## Adapter behaviour to keep in mind

- Use `adapter.delay()` and `adapter.setTimeout()` instead of own sleep functions or plain timers, so everything is cancelled on unload. Background tasks are started with `this.runTask(...)`, which catches and logs errors.
- Lockout protection (window/door contact): every automatic down drive must check `triggerID` / `triggerState` / `triggerStateTilted` and `autoDrive` (`off`, `onlyUp`, `onlyDown`, `upDown`). With an open window the drive is skipped, or stored in `triggerHeight` / `triggerAction` when `driveAfterClose` is set. New drive paths must follow the same pattern (see `shutterDownLiving.ts`, `shutterDownLate.ts`).
- Runtime fields of a shutter (`currentAction`, `currentHeight`, `triggerAction`, `triggerHeight`, `alarmTriggerLevel`, `alarmTriggerAction`, `lastAutoAction`, `sunProtectEndtimerid`, `frostUpHeight`) are persisted in `shutters.currentStates`. The nightly job (02:30) recalculates the times and resets the actions to `none`.
- With the frost height up (`alarmFrostLevelUp`) a shutter can be open below `heightUp`: check "is the shutter open" with `isUpHeight()` and limit new automatic up drives with `frostLimitedUpHeight()` (both in `shutterAlarm.ts`). Drives that leave or reach the open position also have to set `alarmTriggerLevel` / `alarmTriggerAction`, otherwise the end of a frost alarm drives to an outdated position.
- Values are passed to the scheduled area jobs at planning time (e.g. the delays from `delayCalc()`), so calculate them before the jobs are planned.
- Do not cache state values across a wait (`adapter.delay`, drive delay): a run of the sun protection can take minutes, so sensor values must be read again after each wait.
- Light sensor changes within 2 minutes of the last handled one are ignored; `this.elevation` / `this.azimuth` are calculated once on start (without writing `info.Elevation` / `info.Azimut`, writing them triggers the sun protection and elevation drives of all shutters) and then every 5 minutes by `sunPos()`.
- `io-package.json`: on an update js-controller only adds or overwrites attributes of `common` in existing instance objects. To change a flag for existing installations, set it explicitly (e.g. `"messagebox": false`) instead of removing it.
- `instanceObjects`: js-controller keeps the type and the name of existing objects, `updateInstanceObjects()` in `main.ts` creates missing ones and updates the type (and the name while it is still a plain string) on start.
