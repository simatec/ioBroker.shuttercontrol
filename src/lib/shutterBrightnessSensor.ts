import { checkPendingAlarm, checkFrostAlarm, frostLimitedUpHeight, isUpHeight } from './shutterAlarm';
import { setShutterState, setShutterInfo } from './setShutter';
import { CheckInSummerNotDown, GetXmasLevel } from './isSummerTime';
import { driveWindowLevel } from './windowLevel';
import type { ShutterSettings } from './types';

/**
 * @param [d]
 */
function getDate(d?: Date): string {
    d = d || new Date();
    return `${(`0${  d.getHours()}`).slice(-2)  }:${  (`0${  d.getMinutes()}`).slice(-2)}`;
}

// actions of a shutter that was closed for the night (down, between position, xmas, frost, closed with pending sun protection)
const NIGHT_ACTIONS = ['down', 'middle', 'Xmas', 'frost', 'OpenInSunProtect'];
// last automatic actions that closed the shutter for the night
const NIGHT_AUTO_ACTIONS = ['Down_Brightness', 'Down_LivingTime', 'Down_SleepTime', 'Down_ChildrenTime', 'Down_Complete', 'Down_Late', 'Sunset_down', 'GoldenHour_down', 'Elevation_down'];
// no action known: after the nightly reset at 02:30 (calcTimer) and on a fresh install
const NO_ACTIONS = ['none', '', 'undefined', 'null'];

/**
 * The brightness sensor only opens a shutter that is closed for the night. During the day the brightness
 * changes all the time - without this check every new value moved the shutter again and overwrote
 * sun protection, heat protection and manual positions (#794).
 *
 * @param shutter settings of the shutter
 * @returns true if the shutter is in its night position
 */
export function isInNightPosition(shutter: ShutterSettings): boolean {
    // while a window is open the action before the window was opened counts
    const action = String(String(shutter.currentAction).startsWith('triggered') ? shutter.triggerAction : shutter.currentAction);
    if (NIGHT_ACTIONS.includes(action) || NIGHT_AUTO_ACTIONS.includes(String(shutter.lastAutoAction))) {
        return true;
    }
    // the nightly reset sets all actions to 'none' - then the position decides:
    // a shutter that is not open and not at the sun protection height still counts as closed for the night
    if (NO_ACTIONS.includes(action) && NO_ACTIONS.includes(String(shutter.lastAutoAction))) {
        const height = parseFloat(String(shutter.currentHeight));
        return height !== parseFloat(String(shutter.heightUp)) && height !== parseFloat(String(shutter.heightDownSun));
    }
    return false;
}

/**
 * Brightness value of a shutter for closing or opening with the light sensor. The value is set per shutter (#832);
 * a shutter without an own value uses the global value of the light sensor settings.
 *
 * @param adapter adapter instance
 * @param shutter settings of the shutter
 * @param direction 'down' for closing, 'up' for opening
 * @returns brightness value in lux
 */
export function getBrightnessLimit(adapter: ioBroker.Adapter, shutter: ShutterSettings, direction: 'down' | 'up'): number {
    const own = direction === 'down' ? shutter.lightValueDown : shutter.lightValueUp;
    const value = own === undefined || own === null || String(own).trim() === '' ? NaN : parseFloat(String(own).replace(',', '.'));
    if (!isNaN(value)) {
        return value;
    }
    return Number(direction === 'down' ? adapter.config.lightsensorDown : adapter.config.lightsensorUp);
}

/**
 * Evaluates per shutter whether the brightness is below the value for closing. The down drive of a shutter
 * is done only once until the brightness rises above its value again.
 *
 * @param adapter adapter instance
 * @param brightnessValue current brightness value
 * @param shutterSettings all shutter settings
 * @returns brightness down state per shutter name
 */
export function brightnessState(adapter: ioBroker.Adapter, brightnessValue: number, shutterSettings: ShutterSettings[] | undefined): Record<string, boolean> {
    const shutterDownBrightnessTime = adapter.config.lightsensorDownTime;
    const currentTime = getDate();
    const brightnessDown: Record<string, boolean> = {};

    for (const shutter of shutterSettings || []) {
        if (shutter.typeDown == 'lightsensor') {
            brightnessDown[shutter.shutterName] = currentTime > shutterDownBrightnessTime && brightnessValue <= getBrightnessLimit(adapter, shutter, 'down');
        }
    }
    return brightnessDown;
}

/**
 * @param events shutters of the configuration
 * @returns number of shutters without brightness values (configurations before #832), which need the migration
 */
export function countMissingBrightnessValues(events: ShutterSettings[] | undefined): number {
    if (!Array.isArray(events)) {
        return 0;
    }
    return events.filter(e => e && (e.lightValueDown === undefined || e.lightValueUp === undefined)).length;
}

/**
 * Takes over the global brightness values of the light sensor into shutters without own values (configurations
 * before #832), so these shutters drive exactly as before. An empty value is kept: such a shutter uses the global value.
 *
 * @param events shutters of the configuration
 * @param lightsensorDown global brightness value for closing
 * @param lightsensorUp global brightness value for opening
 * @returns new array of the shutters with both values
 */
export function addBrightnessValues(events: ShutterSettings[], lightsensorDown: number | string | undefined, lightsensorUp: number | string | undefined): ShutterSettings[] {
    const down = String(lightsensorDown ?? '');
    const up = String(lightsensorUp ?? '');
    return events.map(e => (e ? {
        ...e,
        lightValueDown: e.lightValueDown === undefined ? down : e.lightValueDown,
        lightValueUp: e.lightValueUp === undefined ? up : e.lightValueUp,
    } : e));
}

/**
 * @param brightnessDown brightness down state per shutter name
 * @returns true if all shutters of type lightsensor are below their value for closing
 */
export function isBrightnessDownForAll(brightnessDown: Record<string, boolean>): boolean {
    const values = Object.values(brightnessDown);
    return values.length > 0 && values.every(v => v === true);
}

/**
 * Drives the shutters of type lightsensor up or down depending on the brightness
 *
 * @param adapter adapter instance
 * @param brightnessValue current brightness value
 * @param shutterSettings all shutter settings
 * @param brightnessDown brightness down state per shutter name (see brightnessState)
 */
export async function shutterBrightnessSensor(adapter: ioBroker.Adapter, brightnessValue: number, shutterSettings: ShutterSettings[], brightnessDown: Record<string, boolean>): Promise<ShutterSettings[] | undefined> {
    const shutterDownBrightnessTime = adapter.config.lightsensorDownTime;
    const shutterUpBrightnessTime = adapter.config.lightsensorUpTime;
    const driveDelayAstro = adapter.config.driveDelayUpAstro != 0 ? adapter.config.driveDelayUpAstro * 1000 : 20;
    const currentTime = getDate();

    if (!shutterSettings) {
        return undefined;
    }

    // every shutter is compared with its own brightness value (#832)
    if (currentTime >= shutterDownBrightnessTime) {
        const result = shutterSettings.filter((d) => d.typeDown == 'lightsensor' &&
            (d.enabled === true || d.enabled === 'true') &&
            brightnessValue <= getBrightnessLimit(adapter, d, 'down') &&
            brightnessDown?.[d.shutterName] !== true);

        if (result.length) {

            for (let i = 0; i < result.length; i++) {
                for (let s = 0; s < shutterSettings.length; s++) {
                    if (shutterSettings[s].shutterName == result[i].shutterName) {
                        const inSummerNotDown = await CheckInSummerNotDown(adapter, shutterSettings[s]);
                        const XmasLevel = await GetXmasLevel(adapter, shutterSettings[s]);
                        const nameDevice = shutterSettings[s].shutterName.replace(/[.;, ]/g, '_');

                        const pendingAlarm = await checkPendingAlarm(adapter, shutterSettings[s]);
                        const statusAlarmFrost = await checkFrostAlarm(adapter, shutterSettings[s]);

                        let targetLevel2Set = 0;
                        let downAction = 'down';

                        if (getDate() < adapter.config.betweenPositionTime) {
                            // between Position Level
                            targetLevel2Set = shutterSettings[s].betweenPosition == true ? parseFloat(String(shutterSettings[s].betweenPositionLevel)) : parseFloat(String(shutterSettings[s].heightDown));
                            downAction = shutterSettings[s].betweenPosition == true ? 'middle' : 'down';
                        } else {
                            targetLevel2Set = parseFloat(String(shutterSettings[s].heightDown));
                            downAction = 'down';
                        }

                        targetLevel2Set = XmasLevel > -1 ? XmasLevel : targetLevel2Set; // xmas level or standard down level
                        downAction = XmasLevel > -1 ? 'Xmas' : downAction; // xmas Action or standard down Action

                        // position to return to after an alarm - stored below only if the shutter is really driven (or waits for an alarm)
                        const alarmTriggerLevel = targetLevel2Set;
                        const alarmTriggerAction = downAction;

                        // overwrite target position and downAction if frost alarm is set.
                        if (statusAlarmFrost == true &&
                            shutterSettings[s].enableAlarmFrost == true &&
                            downAction != 'Xmas') {

                            targetLevel2Set = parseFloat(String(adapter.config.alarmFrostLevel));
                            downAction = 'frost';
                        }

                        if (!inSummerNotDown) {
                            const _autoDownState = await adapter.getStateAsync(`shutters.autoDown.${nameDevice}`).catch((e) => adapter.log.warn(e));

                            if (_autoDownState?.val === true) {
                                shutterSettings[s].alarmTriggerLevel = alarmTriggerLevel;
                                shutterSettings[s].alarmTriggerAction = alarmTriggerAction;

                                if (shutterSettings[s].currentAction != 'triggered' ||
                                    (shutterSettings[s].currentAction) != 'triggered_Tilted' ||
                                    (shutterSettings[s].currentAction) != 'down') {

                                    if (pendingAlarm == false) {
                                        const _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                        const mustValue = (`${  shutterSettings[s].triggerState}`);
                                        const mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${  shutterSettings[s].triggerState}`) : (`${  shutterSettings[s].triggerStateTilted}`);
                                        const currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${  _triggerState.val}`) : '';

                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp' &&
                                                shutterSettings[s].autoDrive != 'off')) {

                                            const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                            if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                                Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound != targetLevel2Set &&
                                                shutterSettings[s].triggerAction != 'down') {

                                                shutterSettings[s].currentHeight = targetLevel2Set;
                                                shutterSettings[s].currentAction = downAction;
                                                shutterSettings[s].lastAutoAction = 'Down_Brightness';
                                                shutterSettings[s].triggerHeight = targetLevel2Set; // reset Trigger
                                                shutterSettings[s].triggerAction = downAction;      // reset Trigger

                                                await setShutterState(adapter, shutterSettings, shutterSettings[s], targetLevel2Set, nameDevice, 'Lightsensor #8');

                                                adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                adapter.log.debug(`save current height: ${shutterSettings[s].currentHeight}% from ${shutterSettings[s].shutterName}`);
                                            } else if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                                Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == targetLevel2Set && (shutterSettings[s].currentHeight != targetLevel2Set ||
                                                    shutterSettings[s].currentAction != downAction)) {

                                                shutterSettings[s].currentHeight = targetLevel2Set;
                                                shutterSettings[s].currentAction = downAction;

                                                await setShutterInfo(adapter, shutterSettings, shutterSettings[s], nameDevice);

                                                adapter.log.debug(`Lightsensor down ${shutterSettings[s].shutterName} already down at: ${targetLevel2Set}% - setting current action: ${shutterSettings[s].currentAction}`);
                                            }

                                            // the shutter is closed first and only then moved to the ventilation height
                                            driveWindowLevel(adapter, shutterSettings, shutterSettings[s], targetLevel2Set, downAction, nameDevice)
                                                .catch((e) => adapter.log.warn(`#driveWindowLevel: ${e}`));
                                        } else if (shutterSettings[s].triggerID == '') {
                                            const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                            if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                                Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound != targetLevel2Set &&
                                                (Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterSettings[s].heightDownSun ||
                                                    isUpHeight(shutterSettings[s], Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound) ||
                                                    Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterSettings[s].triggerDrive)) {

                                                shutterSettings[s].currentHeight = targetLevel2Set;
                                                shutterSettings[s].currentAction = downAction;
                                                shutterSettings[s].lastAutoAction = 'Down_Brightness';

                                                await setShutterState(adapter, shutterSettings, shutterSettings[s], targetLevel2Set, nameDevice, 'Lightsensor #9');

                                                adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                adapter.log.debug(`save current height: ${shutterSettings[s].currentHeight}% from ${shutterSettings[s].shutterName}`);
                                            } else if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                                Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == targetLevel2Set &&
                                                (shutterSettings[s].currentHeight != targetLevel2Set ||
                                                    shutterSettings[s].currentAction != downAction)) {

                                                shutterSettings[s].currentHeight = targetLevel2Set;
                                                shutterSettings[s].currentAction = downAction;

                                                await setShutterInfo(adapter, shutterSettings, shutterSettings[s], nameDevice);

                                                adapter.log.debug(`Lightsensor down ${shutterSettings[s].shutterName} already down at: ${targetLevel2Set}% - setting current action: ${shutterSettings[s].currentAction}`);
                                            }

                                        } else if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                            if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                                Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound != targetLevel2Set &&
                                                (Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterSettings[s].heightDownSun ||
                                                    isUpHeight(shutterSettings[s], Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound) ||
                                                    Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterSettings[s].triggerDrive)) {

                                                shutterSettings[s].triggerHeight = targetLevel2Set;
                                                shutterSettings[s].triggerAction = downAction;

                                                adapter.log.info(`Lightsensor #4 Will close ID: ${shutterSettings[s].shutterName} value: ${targetLevel2Set}% after the window has been closed`);
                                                adapter.log.debug(`save new trigger height: ${targetLevel2Set}%`);
                                                adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                            }
                                        }
                                        await adapter.delay(driveDelayAstro);
                                    } else {
                                        adapter.log.info(`Brighness down not moving now due to active alarm: ${shutterSettings[s].shutterName} value: ${targetLevel2Set}%`);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    } else if (currentTime > shutterUpBrightnessTime) {
        const result = shutterSettings.filter((d) => d.typeUp == 'lightsensor' &&
            (d.enabled === true || d.enabled === 'true') &&
            brightnessValue > getBrightnessLimit(adapter, d, 'up'));

        if (result.length) {

            for (let i = 0; i < result.length; i++) {
                for (let s = 0; s < shutterSettings.length; s++) {
                    if (shutterSettings[s].shutterName == result[i].shutterName) {
                        const nameDevice = shutterSettings[s].shutterName.replace(/[.;, ]/g, '_');

                        if (!isInNightPosition(shutterSettings[s])) {
                            adapter.log.debug(`Lightsensor up ${shutterSettings[s].shutterName}: not in night position (current action: ${shutterSettings[s].currentAction}, last automatic action: ${shutterSettings[s].lastAutoAction}) - nothing to do`);
                            continue;
                        }

                        const pendingAlarm = await checkPendingAlarm(adapter, shutterSettings[s]);

                        const _autoUpState = await adapter.getStateAsync(`shutters.autoUp.${nameDevice}`).catch((e) => adapter.log.warn(e));

                        if (_autoUpState?.val === true) {
                            if (pendingAlarm == false) {
                                let shutterHeight = 0;
                                // action after opening - set below only when the shutter is driven (or already there),
                                // so an open window ('triggered') keeps its state and only gets the new trigger action
                                let upAction = 'up';
                                if (shutterSettings[s].currentAction == 'sunProtect' ||
                                    shutterSettings[s].currentAction == 'OpenInSunProtect') {

                                    shutterHeight = parseFloat(String(shutterSettings[s].heightDownSun));
                                    upAction = 'sunProtect';
                                } else {
                                    shutterHeight = parseFloat(String(shutterSettings[s].heightUp));
                                    shutterHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], shutterHeight);
                                }

                                // saving current required values to alarmtrigger
                                shutterSettings[s].alarmTriggerLevel = shutterHeight;
                                shutterSettings[s].alarmTriggerAction = upAction;


                                const _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                const mustValue = (`${  shutterSettings[s].triggerState}`);
                                const mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${  shutterSettings[s].triggerState}`) : (`${  shutterSettings[s].triggerStateTilted}`);
                                const currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${  _triggerState.val}`) : '';

                                if (pendingAlarm == false) {
                                    if (currentValue === mustValue ||
                                        currentValue === mustValueTilted ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'onlyDown' &&
                                            shutterSettings[s].autoDrive != 'off')) {

                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                            Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound != shutterHeight &&
                                            shutterSettings[s].lastAutoAction != 'up_Brightness') {

                                            shutterSettings[s].currentAction = upAction;
                                            shutterSettings[s].currentHeight = shutterHeight;
                                            shutterSettings[s].lastAutoAction = 'up_Brightness';
                                            shutterSettings[s].triggerHeight = shutterSettings[s].currentHeight; // reset Trigger
                                            shutterSettings[s].triggerAction = shutterSettings[s].currentAction; // reset Trigger

                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], shutterHeight, nameDevice, 'Lightsensor #5');

                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                            adapter.log.debug(`save current height: ${  shutterSettings[s].currentHeight  }%` + ` from ${  shutterSettings[s].shutterName}`);
                                        } else if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                            Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterHeight) {

                                            shutterSettings[s].currentAction = upAction;
                                            shutterSettings[s].currentHeight = shutterHeight;
                                            shutterSettings[s].triggerHeight = shutterSettings[s].currentHeight; // reset Trigger
                                            shutterSettings[s].triggerAction = shutterSettings[s].currentAction; // reset Trigger

                                            await setShutterInfo(adapter, shutterSettings, shutterSettings[s], nameDevice);

                                            adapter.log.debug(`Lightsensor up ${shutterSettings[s].shutterName} already up at: ${shutterSettings[s].heightUp}% - setting current action: ${shutterSettings[s].currentAction}`);
                                        }

                                    } else if (shutterSettings[s].triggerID == '') {
                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                            Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound != shutterHeight &&
                                            shutterSettings[s].lastAutoAction != 'up_Brightness') {

                                            shutterSettings[s].currentAction = upAction;
                                            shutterSettings[s].currentHeight = shutterHeight;
                                            shutterSettings[s].lastAutoAction = 'up_Brightness';

                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], shutterHeight, nameDevice, 'Lightsensor #6');

                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                            adapter.log.debug(`save current height: ${shutterSettings[s].currentHeight}% from ${shutterSettings[s].shutterName}`);
                                        } else if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                            Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterHeight) {

                                            shutterSettings[s].currentAction = upAction;
                                            shutterSettings[s].currentHeight = shutterHeight;
                                            await setShutterInfo(adapter, shutterSettings, shutterSettings[s], nameDevice);

                                            adapter.log.debug(`Lightsensor up ${shutterSettings[s].shutterName} already up at: ${shutterSettings[s].heightUp}% - setting current action: ${shutterSettings[s].currentAction}`);
                                        }

                                    } else if (currentValue != mustValue &&
                                        currentValue != mustValueTilted &&
                                        shutterSettings[s].driveAfterClose == true) {

                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                            Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound != shutterHeight) {

                                            shutterSettings[s].triggerHeight = shutterHeight;
                                            shutterSettings[s].triggerAction = upAction;

                                            adapter.log.info(`Lightsensor #7 Will open ID: ${shutterSettings[s].shutterName} value: ${shutterHeight}% after the window has been closed`);
                                            adapter.log.debug(`save new trigger height: ${shutterHeight}%`);
                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                        } else if (_shutterState?.val !== null && _shutterState?.val !== undefined &&
                                            Math.round((_shutterState.val as number) / adapter.config.shutterStateRound) * adapter.config.shutterStateRound == shutterHeight) {

                                            shutterSettings[s].triggerHeight = shutterHeight;
                                            shutterSettings[s].triggerAction = upAction;

                                            adapter.log.info(`Lightsensor #8 Will open ID: ${shutterSettings[s].shutterName} value: ${shutterHeight}% after is the value for Lightsensor up`);
                                            adapter.log.debug(`save new trigger height: ${shutterHeight}%`);
                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                        }
                                    }
                                }
                                await adapter.delay(driveDelayAstro);
                            } else {
                                let shutterHeight = 0;

                                if (shutterSettings[s].currentAction == 'sunProtect' ||
                                    shutterSettings[s].currentAction == 'OpenInSunProtect') {

                                    shutterHeight = parseFloat(String(shutterSettings[s].heightDownSun));
                                } else {
                                    shutterHeight = parseFloat(String(shutterSettings[s].heightUp));
                                }
                                adapter.log.info(`Brighness up not moving now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterHeight}%`);
                            }
                        }
                    }
                }
            }
        }
    }
    return shutterSettings;
}
