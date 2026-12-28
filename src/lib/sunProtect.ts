import { checkPendingAlarm, frostLimitedUpHeight, isUpHeight } from './shutterAlarm'; // shutterAlarm
import { setShutterState, getDriveCount } from './setShutter'; // set Shutter State
import type { ShutterSettings, ShutterValue } from './types';

/*
 * Note on `sunProtectEndtimerid`:
 * The shutter row keeps either '' (no end delay running), '0' (end delay has expired) or the handle of the
 * running end delay timer in this field. The field is typed `ShutterValue` (string | number), so the timer
 * handle returned by `adapter.setTimeout` is stored with a narrow cast to `ShutterValue`, and it is cast back
 * to `ioBroker.Timeout` for `adapter.clearTimeout`. The values '' and '0' are never passed to clearTimeout.
 */

/**
 * Sun protection by temperature, light and direction (incl. heat protection, hysteresis and end delay)
 *
 * @param adapter ioBroker adapter instance
 * @param elevation current sun elevation
 * @param azimuth current sun azimuth
 * @param shutterSettings all configured shutters
 * @param sensorId only check the shutters that use this temperature or light sensor (all shutters if empty)
 */
export async function sunProtect(
    adapter: ioBroker.Adapter,
    elevation: number,
    azimuth: number,
    shutterSettings: ShutterSettings[],
    sensorId?: string,
): Promise<ShutterSettings[] | undefined> {
    const driveDelayUpSleep = adapter.config.driveDelayUpAstro != 0 ? adapter.config.driveDelayUpAstro * 1000 : 20;
    const vRound = adapter.config.shutterStateRound;

    // Temperature and light sensors are shared by many shutters, so each one is read only once per run. After a
    // drive the run waits, and the sensors may have changed in the meantime - the cache is cleared after every wait.
    const sensorStates = new Map<string, Promise<ioBroker.State | null | undefined | void>>();

    // the drive delay keeps several shutters from starting at the same time - only needed after a real drive
    const driveDelay = async (drivesBefore: number): Promise<void> => {
        if (getDriveCount() !== drivesBefore) {
            await adapter.delay(driveDelayUpSleep);
            sensorStates.clear(); // read the sensors again after waiting
        }
    };
    // a changed sensor only concerns the shutters that use it; sun position changes check all shutters
    const usesSensor = (d: ShutterSettings): boolean => !sensorId ||
        d.tempSensor === sensorId || d.outsideTempSensor === sensorId || d.lightSensor === sensorId;

    const readSensor = (id: string | undefined): Promise<ioBroker.State | null | undefined | void> => {
        if (!id) {
            return Promise.resolve(null);
        }
        let state = sensorStates.get(id);
        if (!state) {
            state = adapter.getForeignStateAsync(id).catch((e) => adapter.log.warn(e));
            sensorStates.set(id, state);
        }
        return state;
    };

    await adapter.delay(2000);
    if (shutterSettings) {
        const result = shutterSettings.filter((d) => (d.enabled === true || d.enabled === 'true') && usesSensor(d)); // Filter enabled

        if (elevation > adapter.config.sunProtEndElevation) {
            for (let i = 0; i < result.length; i++) {
                for (let s = 0; s < shutterSettings.length; s++) {
                    if (shutterSettings[s].shutterName == result[i].shutterName) {
                        const drivesBefore = getDriveCount();
                        let resultDirectionRangeMinus = 0;
                        let resultDirectionRangePlus = 0;
                        let convertShutter = false;
                        let heightDownSun = shutterSettings[s].heightDownSun;

                        const nameDevice = shutterSettings[s].shutterName.replace(/[.;, ]/g, '_');

                        if (parseFloat(String(shutterSettings[s].heightDown)) < parseFloat(String(shutterSettings[s].heightUp))) {
                            convertShutter = false;
                        } else if (parseFloat(String(shutterSettings[s].heightDown)) > parseFloat(String(shutterSettings[s].heightUp))) {
                            convertShutter = true;
                        }

                        const pendingAlarm = await checkPendingAlarm(adapter, shutterSettings[s]);

                        const _autoSunState = await adapter.getStateAsync(`shutters.autoSun.${nameDevice}`).catch((e) => adapter.log.warn(e));

                        if (_autoSunState?.val === true) {
                            let currentValue = '';
                            let _triggerState;
                            let mustValue = '';
                            let mustValueTilted = '';

                            switch (shutterSettings[s].type) {

                                // +++++++++++++++++ sunprotect with in/outside temperature and Lightsensor +++++++++++++++

                                case 'in- & outside temperature': // in- & outside temperature
                                    _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                    mustValue = (`${shutterSettings[s].triggerState}`);
                                    mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                                    currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                                    if ((currentValue === mustValue ||
                                        currentValue === mustValueTilted) &&
                                        shutterSettings[s].tempSensor != '' ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'off' &&
                                            shutterSettings[s].tempSensor != '') ||
                                        (shutterSettings[s].triggerID == '' &&
                                            shutterSettings[s].tempSensor != '')) {

                                        let insideTemp = 0;
                                        let outsideTemp = 0;
                                        let sunLight = 0;

                                        const _insideTempState = await readSensor(shutterSettings[s].tempSensor);
                                        insideTemp = _insideTempState?.val ? parseFloat(String(_insideTempState.val)) : 0;

                                        const _outsideTempState = await readSensor(shutterSettings[s].outsideTempSensor);
                                        outsideTemp = _outsideTempState?.val ? parseFloat(String(_outsideTempState.val)) : 0;

                                        const _sunLight = await readSensor(shutterSettings[s].lightSensor);
                                        sunLight = _sunLight?.val ? parseFloat(String(_sunLight.val)) : 0;

                                        // heatProtection - the shutter may move on from the sun protection height to heightDown.
                                        // currentAction is kept: if the shutter is not driven in this run (e.g. cloudy), the sun protection
                                        // must still be able to end later (#794)
                                        let heatActive = false;
                                        if (shutterSettings[s].heatProtection == true &&
                                            Number(shutterSettings[s].tempHeatProtection) < outsideTemp &&
                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown) {

                                            heatActive = true;
                                            heightDownSun = shutterSettings[s].heightDown;
                                            adapter.log.debug(`Heat Protection for ${shutterSettings[s].shutterName} is active`);
                                            adapter.log.debug(`currentAction ${shutterSettings[s].currentAction}`);

                                        } else {
                                            heightDownSun = shutterSettings[s].heightDownSun;
                                        }

                                        // bright again: stop a running end delay and also reset an expired one ('0') -
                                        // otherwise the next time it gets darker the sun protection ends without any delay
                                        if (shutterSettings[s].sunProtectEndtimerid != '' &&
                                            shutterSettings[s].lightSensor != '' &&
                                            Number(shutterSettings[s].valueLight) < sunLight) {

                                            if (shutterSettings[s].sunProtectEndtimerid != '0') {
                                                adapter.log.debug(`Stopping sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                adapter.clearTimeout(shutterSettings[s].sunProtectEndtimerid as unknown as ioBroker.Timeout);
                                            } else {
                                                adapter.log.debug(`Reset expired sunprotect delay for ${shutterSettings[s].shutterName}`);
                                            }
                                            shutterSettings[s].sunProtectEndtimerid = '';
                                        }

                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (insideTemp > Number(shutterSettings[s].tempInside)) {
                                                if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                    (shutterSettings[s].lightSensor != '' &&
                                                        Number(shutterSettings[s].valueLight) < sunLight ||
                                                        shutterSettings[s].lightSensor == '') &&
                                                    (shutterSettings[s].currentAction != 'sunProtect' || heatActive) &&
                                                    shutterSettings[s].currentAction != 'OpenInSunProtect' &&
                                                    shutterSettings[s].currentAction != 'Manu_Mode') {

                                                    if (pendingAlarm == false) {
                                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                            if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                                convertShutter == false) ||
                                                                (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                    convertShutter == true)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                (isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) ||
                                                                    (shutterSettings[s].heatProtection == true &&
                                                                        Number(shutterSettings[s].tempHeatProtection) < outsideTemp))) {

                                                                shutterSettings[s].currentAction = 'sunProtect';
                                                                shutterSettings[s].lastAutoAction = 'down_Sunprotect';
                                                                shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun)); // position to return to after an alarm
                                                                shutterSettings[s].alarmTriggerAction = 'sunProtect';
                                                                shutterSettings[s].currentHeight = heightDownSun;

                                                                await setShutterState(adapter, shutterSettings, shutterSettings[s], parseFloat(String(heightDownSun)), nameDevice, 'Sunprotect #410');

                                                                adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is active`);
                                                                adapter.log.debug(`Temperature inside: ${insideTemp} > ${shutterSettings[s].tempInside} AND ( Temperatur outside: ${outsideTemp} > ${shutterSettings[s].tempOutside} AND Light: ${sunLight} > ${shutterSettings[s].valueLight} )`);
                                                                adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                                adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`);
                                                            } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightDown)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                                shutterSettings[s].currentAction != 'down' &&
                                                                shutterSettings[s].currentAction != 'middle' &&
                                                                shutterSettings[s].currentAction != 'Xmas' &&
                                                                shutterSettings[s].firstCompleteUp == true) { //check currentAction!=down here. If shutter is already closed sunProtect must not be set. Otherwise shutter will be opened again when sunProtect ends!
                                                                // Shutter closed. Set currentAction = sunProtect when sunProtect starts => 
                                                                // If shutter is opened automatically it can be opened in height heightDownSun directly
                                                                shutterSettings[s].currentAction = 'OpenInSunProtect';

                                                                await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                                adapter.log.debug(`Set sunprotect mode for ${shutterSettings[s].shutterName}. Currently closed. Set to sunprotect if shutter will be opened automatically`);
                                                            } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightDown &&
                                                                shutterSettings[s].currentAction == '') {
                                                                //Shutter is in position = sunProtect. Maybe restart of adapter. sunProtect not set -> 
                                                                // set sunProtect again
                                                                shutterSettings[s].currentAction = 'sunProtect';

                                                                await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                                adapter.log.debug(`${shutterSettings[s].shutterName}: Shutter is in position sunProtect. Reset mode sunProtect to cancel sunProtect automatically. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} HeightDownSun:${heightDownSun}`);
                                                            }
                                                        }
                                                    } else {
                                                        adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                        shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                        shutterSettings[s].alarmTriggerAction = 'sunProtect';
                                                    }
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (insideTemp > Number(shutterSettings[s].tempInside)) {
                                                if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                    (shutterSettings[s].lightSensor != '' &&
                                                        Number(shutterSettings[s].valueLight) < sunLight ||
                                                        shutterSettings[s].lightSensor == '') &&
                                                    shutterSettings[s].triggerAction != 'sunProtect' &&
                                                    shutterSettings[s].triggerAction != 'OpenInSunProtect' &&
                                                    shutterSettings[s].triggerAction != 'Manu_Mode') {

                                                    if (pendingAlarm == false) {
                                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp} AND triggerAction:${shutterSettings[s].triggerAction} != down `);

                                                            if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                                convertShutter == false) ||
                                                                (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                    convertShutter == true)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) &&
                                                                shutterSettings[s].triggerAction != 'down' &&
                                                                shutterSettings[s].currentAction != 'middle' &&
                                                                shutterSettings[s].currentAction != 'Xmas') {

                                                                shutterSettings[s].triggerHeight = parseFloat(String(heightDownSun));
                                                                shutterSettings[s].triggerAction = 'sunProtect';

                                                                adapter.log.info(` Will sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);
                                                                adapter.log.debug(`save new trigger height: ${heightDownSun}%`);
                                                                adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                            }

                                                        }
                                                    } else {
                                                        adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                        shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                        shutterSettings[s].alarmTriggerAction = 'sunProtect';
                                                    }
                                                }
                                            }
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyDown') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisInside = (((100 - Number(shutterSettings[s].hysteresisInside)) / 100) * Number(shutterSettings[s].tempInside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#1 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);

                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#1.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }
                                            if (insideTemp < parseFloat(hysteresisInside) ||
                                                (parseFloat(hysteresisOutside) > outsideTemp ||
                                                    shutterSettings[s].lightSensor != '' &&
                                                    parseFloat(hysteresisLight) > sunLight &&
                                                    shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp &&
                                                    shutterSettings[s].lightSensor == '')) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].currentAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].sunProtectEndtimerid = '';
                                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].currentAction = 'up';
                                                            shutterSettings[s].currentHeight = upHeight;
                                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'up';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #411');

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active`);
                                                            adapter.log.debug(`Temperature inside: ${insideTemp} < ${hysteresisInside} OR ( Temperature outside: ${outsideTemp} < ${hysteresisOutside} OR Light: ${sunLight} < ${hysteresisLight} )`);
                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`)
                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].sunProtectEndtimerid = ''
                                                            shutterSettings[s].currentAction = 'none';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisInside = (((100 - Number(shutterSettings[s].hysteresisInside)) / 100) * Number(shutterSettings[s].tempInside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#2 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);
                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#2.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }
                                            if (insideTemp < parseFloat(hysteresisInside) ||
                                                (parseFloat(hysteresisOutside) > outsideTemp ||
                                                    shutterSettings[s].lightSensor != '' &&
                                                    parseFloat(hysteresisLight) > sunLight &&
                                                    shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp &&
                                                    shutterSettings[s].lightSensor == '')) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                                            adapter.log.debug(`Temperature inside: ${insideTemp} < ${hysteresisInside} OR ( Temperature outside: ${outsideTemp} < ${hysteresisOutside} OR Light: ${sunLight} < ${hysteresisLight} )`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(shutterSettings[s].heightUp)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightUp)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(`#1 Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].triggerHeight}% after is the value for up`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].sunProtectEndtimerid = ''
                                                            shutterSettings[s].triggerAction = 'none';
                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';
                                                }
                                            }
                                        }
                                    }
                                    await driveDelay(drivesBefore);
                                    break;

                                //////////////////////////////////////////////////////////////////////////////////////////////////////

                                // +++++++++++++++++ sunprotect with in/outside temperature, Lightsensor and direction +++++++++++++++

                                case 'in- & outside temperature and direction': // in- & outside temperature and direction
                                    resultDirectionRangeMinus = parseInt(String(shutterSettings[s].direction)) - parseInt(String(shutterSettings[s].directionRange));
                                    resultDirectionRangePlus = parseInt(String(shutterSettings[s].direction)) + parseInt(String(shutterSettings[s].directionRange));

                                    _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                    mustValue = (`${shutterSettings[s].triggerState}`);
                                    mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                                    currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                                    if ((currentValue === mustValue ||
                                        currentValue === mustValueTilted) &&
                                        shutterSettings[s].tempSensor != '' ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'off' &&
                                            shutterSettings[s].tempSensor != '') ||
                                        (shutterSettings[s].triggerID == '' &&
                                            shutterSettings[s].tempSensor != '')) {

                                        let insideTemp = 0;
                                        let outsideTemp = 0;
                                        let sunLight = 0;

                                        const _insideTempState = await readSensor(shutterSettings[s].tempSensor);

                                        insideTemp = _insideTempState?.val ? parseFloat(String(_insideTempState.val)) : 0;

                                        const _outsideTempState = await readSensor(shutterSettings[s].outsideTempSensor);
                                        outsideTemp = _outsideTempState?.val ? parseFloat(String(_outsideTempState.val)) : 0;

                                        // heatProtection - the shutter may move on from the sun protection height to heightDown.
                                        // currentAction is kept: if the shutter is not driven in this run (e.g. cloudy), the sun protection
                                        // must still be able to end later (#794)
                                        let heatActive = false;
                                        if (shutterSettings[s].heatProtection == true &&
                                            Number(shutterSettings[s].tempHeatProtection) < outsideTemp &&
                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown) {

                                            heatActive = true;
                                            heightDownSun = shutterSettings[s].heightDown;
                                            adapter.log.debug(`Heat Protection for ${shutterSettings[s].shutterName} is active`);
                                        } else {
                                            heightDownSun = shutterSettings[s].heightDownSun;
                                        }

                                        const _sunLight = await readSensor(shutterSettings[s].lightSensor);
                                        sunLight = _sunLight?.val ? parseFloat(String(_sunLight.val)) : 0;

                                        // bright again: stop a running end delay and also reset an expired one ('0') -
                                        // otherwise the next time it gets darker the sun protection ends without any delay
                                        if (shutterSettings[s].sunProtectEndtimerid != '' &&
                                            shutterSettings[s].lightSensor != '' &&
                                            Number(shutterSettings[s].valueLight) < sunLight) {

                                            if (shutterSettings[s].sunProtectEndtimerid != '0') {
                                                adapter.log.debug(`Stopping sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                adapter.clearTimeout(shutterSettings[s].sunProtectEndtimerid as unknown as ioBroker.Timeout);
                                            } else {
                                                adapter.log.debug(`Reset expired sunprotect delay for ${shutterSettings[s].shutterName}`);
                                            }
                                            shutterSettings[s].sunProtectEndtimerid = '';
                                        }

                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (resultDirectionRangeMinus < azimuth &&
                                                resultDirectionRangePlus > azimuth &&
                                                insideTemp > Number(shutterSettings[s].tempInside)) {

                                                if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                    (shutterSettings[s].lightSensor != '' &&
                                                        Number(shutterSettings[s].valueLight) < sunLight ||
                                                        shutterSettings[s].lightSensor == '') &&
                                                    (shutterSettings[s].currentAction != 'sunProtect' || heatActive) &&
                                                    shutterSettings[s].currentAction != 'OpenInSunProtect' &&
                                                    shutterSettings[s].currentAction != 'Manu_Mode') {

                                                    if (pendingAlarm == false) {

                                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                            if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                                convertShutter == false) ||
                                                                (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                    convertShutter == true)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                (isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) ||
                                                                    (shutterSettings[s].heatProtection == true &&
                                                                        Number(shutterSettings[s].tempHeatProtection) < outsideTemp))) {

                                                                shutterSettings[s].currentAction = 'sunProtect';
                                                                shutterSettings[s].currentHeight = heightDownSun;
                                                                shutterSettings[s].lastAutoAction = 'down_Sunprotect';
                                                                shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun)); // position to return to after an alarm
                                                                shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                                await setShutterState(adapter, shutterSettings, shutterSettings[s], parseFloat(String(heightDownSun)), nameDevice, 'Sunprotect #412');

                                                                adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is active`);
                                                                adapter.log.debug(`Temperature inside: ${insideTemp} > ${shutterSettings[s].tempInside} AND ( Temperatur outside: ${outsideTemp} > ${shutterSettings[s].tempOutside} AND Light: ${sunLight} > ${shutterSettings[s].valueLight} )`);
                                                                adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`);
                                                                adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                                adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`)
                                                            } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightDown)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                                shutterSettings[s].currentAction != 'down' &&
                                                                shutterSettings[s].currentAction != 'middle' &&
                                                                shutterSettings[s].currentAction != 'Xmas' &&
                                                                shutterSettings[s].firstCompleteUp == true) { //check currentAction!=down here. If shutter is already closed sunProtect must not be set. Otherwise shutter will be opened again when sunProtect ends!
                                                                // Shutter closed. Set currentAction = sunProtect when sunProtect starts => 
                                                                // If shutter is opened automatically it can be opened in height heightDownSun directly
                                                                shutterSettings[s].currentAction = 'OpenInSunProtect';
                                                                adapter.log.debug(`Set sunprotect mode for ${shutterSettings[s].shutterName}. Currently closed. Set to sunprotect if shutter will be opened automatically`);
                                                            } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightDown &&
                                                                shutterSettings[s].currentAction == '') {
                                                                // Shutter is in position = sunProtect. Maybe restart of adapter. sunProtect not set -> 
                                                                // set sunProtect again
                                                                shutterSettings[s].currentAction = 'sunProtect';

                                                                await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                                adapter.log.debug(`${shutterSettings[s].shutterName}: Shutter is in position sunProtect. Reset mode sunProtect to cancel sunProtect automatically. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} HeightDownSun:${heightDownSun}`);
                                                            }
                                                        }
                                                    } else {
                                                        adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                        shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                        shutterSettings[s].alarmTriggerAction = 'sunProtect';
                                                    }
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (resultDirectionRangeMinus < azimuth &&
                                                resultDirectionRangePlus > azimuth &&
                                                insideTemp > Number(shutterSettings[s].tempInside)) {

                                                if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                    (shutterSettings[s].lightSensor != '' &&
                                                        Number(shutterSettings[s].valueLight) < sunLight ||
                                                        shutterSettings[s].lightSensor == '') &&
                                                    shutterSettings[s].triggerAction != 'sunProtect' &&
                                                    shutterSettings[s].triggerAction != 'OpenInSunProtect' &&
                                                    shutterSettings[s].triggerAction != 'Manu_Mode') {

                                                    if (pendingAlarm == false) {
                                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp} AND triggerAction:${shutterSettings[s].triggerAction} != down `);

                                                            if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                                convertShutter == false) ||
                                                                (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                    convertShutter == true)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) &&
                                                                shutterSettings[s].triggerAction != 'down' &&
                                                                shutterSettings[s].currentAction != 'middle' &&
                                                                shutterSettings[s].currentAction != 'Xmas') {

                                                                shutterSettings[s].triggerHeight = parseFloat(String(heightDownSun));
                                                                shutterSettings[s].triggerAction = 'sunProtect';

                                                                adapter.log.info(` Will sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed`);

                                                                adapter.log.debug(`save new trigger height: ${heightDownSun}%`);
                                                                adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                            }
                                                        }
                                                    } else {
                                                        shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                        shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                        adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                    }
                                                }
                                            }
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyDown') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisInside = (((100 - Number(shutterSettings[s].hysteresisInside)) / 100) * Number(shutterSettings[s].tempInside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#3 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);
                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#3.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }

                                            if (insideTemp < parseFloat(hysteresisInside) ||
                                                resultDirectionRangePlus < azimuth ||
                                                (parseFloat(hysteresisOutside) > outsideTemp ||
                                                    shutterSettings[s].lightSensor != '' &&
                                                    parseFloat(hysteresisLight) > sunLight &&
                                                    shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp &&
                                                    shutterSettings[s].lightSensor == '')) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].currentAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].sunProtectEndtimerid = '';
                                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].currentAction = 'up';
                                                            shutterSettings[s].currentHeight = upHeight;
                                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'up';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #413');

                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active`);
                                                            adapter.log.debug(`Range: ${resultDirectionRangePlus} < ${azimuth} OR Temperature inside: ${insideTemp} < ${hysteresisInside} OR ( Temperature outside: ${outsideTemp} < ${hysteresisOutside} OR Light: ${sunLight} < ${hysteresisLight})`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${shutterSettings[s].heightUp}%`);
                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].sunProtectEndtimerid = ''
                                                            shutterSettings[s].currentAction = 'none';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisInside = (((100 - Number(shutterSettings[s].hysteresisInside)) / 100) * Number(shutterSettings[s].tempInside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#4 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);

                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#4.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }
                                            if (insideTemp < parseFloat(hysteresisInside) ||
                                                resultDirectionRangePlus < azimuth ||
                                                (parseFloat(hysteresisOutside) > outsideTemp ||
                                                    shutterSettings[s].lightSensor != '' &&
                                                    parseFloat(hysteresisLight) > sunLight &&
                                                    shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp &&
                                                    shutterSettings[s].lightSensor == '')) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                                            adapter.log.debug(`Temperature inside: ${insideTemp} < ${hysteresisInside} OR ( Temperature outside: ${outsideTemp} < ${hysteresisOutside} OR Light: ${sunLight} < ${hysteresisLight} )`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);

                                                        } else if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(shutterSettings[s].heightUp)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightUp)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(`#2 Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].triggerHeight}% after is the value for up`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].triggerAction = 'none';

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                    }
                                    await driveDelay(drivesBefore);
                                    break;

                                //////////////////////////////////////////////////////////////////////////////////////////////////////

                                // +++++++++++++++++ sunprotect with outside temperature, Lightsensor and direction +++++++++++++++

                                case 'outside temperature and direction': //outside temperature and direction
                                    resultDirectionRangeMinus = parseInt(String(shutterSettings[s].direction)) - parseInt(String(shutterSettings[s].directionRange));
                                    resultDirectionRangePlus = parseInt(String(shutterSettings[s].direction)) + parseInt(String(shutterSettings[s].directionRange));

                                    _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                    mustValue = (`${shutterSettings[s].triggerState}`);
                                    mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                                    currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                                    if (currentValue === mustValue ||
                                        currentValue === mustValueTilted ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'off') ||
                                        (shutterSettings[s].triggerID == '')) {

                                        let outsideTemp = 0;
                                        let sunLight = 0;

                                        const _outsideTempState = await readSensor(shutterSettings[s].outsideTempSensor);
                                        outsideTemp = _outsideTempState?.val ? parseFloat(String(_outsideTempState.val)) : 0;

                                        // heatProtection - the shutter may move on from the sun protection height to heightDown.
                                        // currentAction is kept: if the shutter is not driven in this run (e.g. cloudy), the sun protection
                                        // must still be able to end later (#794)
                                        let heatActive = false;
                                        if (shutterSettings[s].heatProtection == true &&
                                            Number(shutterSettings[s].tempHeatProtection) < outsideTemp &&
                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown) {

                                            heatActive = true;
                                            heightDownSun = shutterSettings[s].heightDown;
                                            adapter.log.debug(`Heat Protection for ${shutterSettings[s].shutterName} is active`);
                                        } else {
                                            heightDownSun = shutterSettings[s].heightDownSun;
                                        }

                                        const _sunLight = await readSensor(shutterSettings[s].lightSensor);
                                        sunLight = _sunLight?.val ? parseFloat(String(_sunLight.val)) : 0;

                                        // bright again: stop a running end delay and also reset an expired one ('0') -
                                        // otherwise the next time it gets darker the sun protection ends without any delay
                                        if (shutterSettings[s].sunProtectEndtimerid != '' &&
                                            shutterSettings[s].lightSensor != '' &&
                                            Number(shutterSettings[s].valueLight) < sunLight) {

                                            if (shutterSettings[s].sunProtectEndtimerid != '0') {
                                                adapter.log.debug(`Stopping sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                adapter.clearTimeout(shutterSettings[s].sunProtectEndtimerid as unknown as ioBroker.Timeout);
                                            } else {
                                                adapter.log.debug(`Reset expired sunprotect delay for ${shutterSettings[s].shutterName}`);
                                            }
                                            shutterSettings[s].sunProtectEndtimerid = '';
                                        }

                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (resultDirectionRangeMinus < azimuth && resultDirectionRangePlus > azimuth) {
                                                if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                    (shutterSettings[s].lightSensor != '' &&
                                                        Number(shutterSettings[s].valueLight) < sunLight ||
                                                        shutterSettings[s].lightSensor == '') &&
                                                    (shutterSettings[s].currentAction != 'sunProtect' || heatActive) &&
                                                    shutterSettings[s].currentAction != 'OpenInSunProtect' &&
                                                    shutterSettings[s].currentAction != 'Manu_Mode') {

                                                    if (pendingAlarm == false) {
                                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                            if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                                convertShutter == false) ||
                                                                (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                    convertShutter == true)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                (isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) ||
                                                                    (shutterSettings[s].heatProtection == true &&
                                                                        Number(shutterSettings[s].tempHeatProtection) < outsideTemp))) {

                                                                shutterSettings[s].currentAction = 'sunProtect';
                                                                shutterSettings[s].currentHeight = heightDownSun;
                                                                shutterSettings[s].lastAutoAction = 'down_Sunprotect';
                                                                shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun)); // position to return to after an alarm
                                                                shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                                await setShutterState(adapter, shutterSettings, shutterSettings[s], parseFloat(String(heightDownSun)), nameDevice, 'Sunprotect #414');

                                                                adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                                adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is active`);
                                                                adapter.log.debug(`Temperatur outside: ${outsideTemp} > ${shutterSettings[s].tempOutside} AND Light: ${sunLight} > ${shutterSettings[s].valueLight}`);
                                                                adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`)
                                                            } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightDown)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                                shutterSettings[s].currentAction != 'down' &&
                                                                shutterSettings[s].currentAction != 'middle' &&
                                                                shutterSettings[s].currentAction != 'Xmas' &&
                                                                shutterSettings[s].firstCompleteUp == true) { //check currentAction!=down here. If shutter is already closed sunProtect must not be set. Otherwise shutter will be opened again when sunProtect ends!
                                                                // Shutter closed. Set currentAction = sunProtect when sunProtect starts => 
                                                                // If shutter is opened automatically it can be opened in height heightDownSun directly
                                                                shutterSettings[s].currentAction = 'OpenInSunProtect';

                                                                await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                                adapter.log.debug(`Set sunprotect mode for ${shutterSettings[s].shutterName}. Currently closed. Set to sunprotect if shutter will be opened automatically`);
                                                            } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                                shutterSettings[s].currentHeight != shutterSettings[s].heightDown &&
                                                                shutterSettings[s].currentAction == '') {
                                                                // Shutter is in position = sunProtect. Maybe restart of adapter. sunProtect not set ->
                                                                // set sunProtect again
                                                                shutterSettings[s].currentAction = 'sunProtect';

                                                                await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                                adapter.log.debug(`${shutterSettings[s].shutterName}: Shutter is in position sunProtect. Reset mode sunProtect to cancel sunProtect automatically. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} HeightDownSun:${heightDownSun}`);
                                                            }
                                                        }
                                                    } else {
                                                        shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                        shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                        adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                    }
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (resultDirectionRangeMinus < azimuth && resultDirectionRangePlus > azimuth) {
                                                if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                    (shutterSettings[s].lightSensor != '' &&
                                                        Number(shutterSettings[s].valueLight) < sunLight ||
                                                        shutterSettings[s].lightSensor == '') &&
                                                    shutterSettings[s].triggerAction != 'sunProtect' &&
                                                    shutterSettings[s].triggerAction != 'OpenInSunProtect' &&
                                                    shutterSettings[s].triggerAction != 'Manu_Mode') {

                                                    if (pendingAlarm == false) {
                                                        const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                        if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                            if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                                convertShutter == false) ||
                                                                (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                    convertShutter == true)) &&
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                                isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) &&
                                                                shutterSettings[s].triggerAction != 'down' &&
                                                                shutterSettings[s].currentAction != 'middle' &&
                                                                shutterSettings[s].currentAction != 'Xmas') {

                                                                shutterSettings[s].triggerHeight = parseFloat(String(heightDownSun));
                                                                shutterSettings[s].triggerAction = 'sunProtect';

                                                                adapter.log.info(` Will sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                                adapter.log.debug(`save new trigger height: ${heightDownSun}%`);
                                                                adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                            }

                                                        }
                                                    } else {
                                                        shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                        shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                        adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                    }
                                                }
                                            }
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyDown') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#5 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);

                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#5.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }

                                            if (resultDirectionRangePlus < azimuth ||
                                                (parseFloat(hysteresisOutside) > outsideTemp ||
                                                    shutterSettings[s].lightSensor != '' &&
                                                    parseFloat(hysteresisLight) > sunLight &&
                                                    shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp &&
                                                    shutterSettings[s].lightSensor == '')) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].currentAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].sunProtectEndtimerid = '';
                                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].currentAction = 'up';
                                                            shutterSettings[s].currentHeight = upHeight;
                                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'up';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #415');

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active`);
                                                            adapter.log.debug(`Temperature outside: ${outsideTemp} < ${hysteresisOutside} OR Light: ${sunLight} < ${hysteresisLight}`);
                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${shutterSettings[s].heightUp}%`)
                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].currentAction = 'none';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#6 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);
                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#6.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }
                                            if (resultDirectionRangePlus < azimuth ||
                                                (parseFloat(hysteresisOutside) > outsideTemp ||
                                                    shutterSettings[s].lightSensor != '' &&
                                                    parseFloat(hysteresisLight) > sunLight &&
                                                    shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp &&
                                                    shutterSettings[s].lightSensor == '')) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                        } else if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(shutterSettings[s].heightUp)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightUp)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(`#3 Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].triggerHeight}% after is the value for up`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].sunProtectEndtimerid = ''
                                                            shutterSettings[s].triggerAction = 'none';

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                    }
                                    await driveDelay(drivesBefore);
                                    break;

                                //////////////////////////////////////////////////////////////////////////////////////////////////////

                                // ++++++++++++++++++++++++++++++ sunprotect with direction ++++++++++++++++++++++++++++++++++

                                case 'only direction': //only direction
                                    resultDirectionRangeMinus = parseInt(String(shutterSettings[s].direction)) - parseInt(String(shutterSettings[s].directionRange));
                                    resultDirectionRangePlus = parseInt(String(shutterSettings[s].direction)) + parseInt(String(shutterSettings[s].directionRange));

                                    _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                    mustValue = (`${shutterSettings[s].triggerState}`);
                                    mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                                    currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                                    if (currentValue === mustValue ||
                                        currentValue === mustValueTilted ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'off') ||
                                        (shutterSettings[s].triggerID == '')) {

                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted || (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (resultDirectionRangeMinus < azimuth &&
                                                resultDirectionRangePlus > azimuth &&
                                                shutterSettings[s].currentAction != 'sunProtect' &&
                                                shutterSettings[s].currentAction != 'OpenInSunProtect' &&
                                                shutterSettings[s].currentAction != 'Manu_Mode') {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                        adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                        if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                            convertShutter == false) ||
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                convertShutter == true)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight)) {

                                                            shutterSettings[s].currentAction = 'sunProtect';
                                                            shutterSettings[s].currentHeight = heightDownSun;
                                                            shutterSettings[s].lastAutoAction = 'down_Sunprotect';
                                                            shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun)); // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], parseFloat(String(heightDownSun)), nameDevice, 'Sunprotect #416');

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is active`);
                                                            adapter.log.debug(`RangeMinus: ${resultDirectionRangeMinus} < ${azimuth}RangePlus: ${resultDirectionRangePlus} > ${azimuth}`);
                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`);
                                                        } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightDown)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                            shutterSettings[s].currentAction != 'down' &&
                                                            shutterSettings[s].currentAction != 'middle' &&
                                                            shutterSettings[s].currentAction != 'Xmas' &&
                                                            shutterSettings[s].firstCompleteUp == true) { //check currentAction!=down here. If shutter is already closed sunProtect must not be set. Otherwise shutter will be opened again when sunProtect ends!
                                                            // Shutter closed. Set currentAction = sunProtect when sunProtect starts => 
                                                            // If shutter is opened automatically it can be opened in height heightDownSun directly
                                                            shutterSettings[s].currentAction = 'OpenInSunProtect';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`Set sunprotect mode for ${shutterSettings[s].shutterName}. Currently closed. Set to sunprotect if shutter will be opened automatically`);
                                                        } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown &&
                                                            shutterSettings[s].currentAction == '') {
                                                            // Shutter is in position = sunProtect. Maybe restart of adapter. sunProtect not set ->
                                                            // set sunProtect again
                                                            shutterSettings[s].currentAction = 'sunProtect';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Shutter is in position sunProtect. Reset mode sunProtect to cancel sunProtect automatically. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} HeightDownSun:${heightDownSun}`);
                                                        }
                                                    }
                                                } else {
                                                    shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                    shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                    adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (resultDirectionRangeMinus < azimuth &&
                                                resultDirectionRangePlus > azimuth &&
                                                shutterSettings[s].triggerAction != 'sunProtect' &&
                                                shutterSettings[s].triggerAction != 'OpenInSunProtect' &&
                                                shutterSettings[s].triggerAction != 'Manu_Mode') {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                        adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                        if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) && convertShutter == false) ||
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) && convertShutter == true)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) &&
                                                            shutterSettings[s].triggerAction != 'down' &&
                                                            shutterSettings[s].currentAction != 'middle' &&
                                                            shutterSettings[s].currentAction != 'Xmas') {

                                                            shutterSettings[s].triggerHeight = parseFloat(String(heightDownSun));
                                                            shutterSettings[s].triggerAction = 'sunProtect';

                                                            adapter.log.info(` Will sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`save new trigger height: ${heightDownSun}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                        }
                                                    }
                                                } else {
                                                    shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                    shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                    adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                }

                                            }
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyDown') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (resultDirectionRangePlus < azimuth) {
                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                        if (shutterSettings[s].currentAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].currentAction = 'up';
                                                            shutterSettings[s].currentHeight = upHeight;
                                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'up';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #417');

                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active`);
                                                            adapter.log.debug(`Range: ${resultDirectionRangePlus} < ${azimuth}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${shutterSettings[s].heightUp}%`)
                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].currentAction = 'none';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (resultDirectionRangePlus < azimuth) {
                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                        if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                        } else if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(shutterSettings[s].heightUp)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightUp)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(`#4 Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].triggerHeight}% after is the value for up`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].triggerAction = 'none';

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                    }
                                    await driveDelay(drivesBefore);
                                    break;

                                //////////////////////////////////////////////////////////////////////////////////////////////////////

                                // ++++++++++++++++++++++++ sunprotect with outside temperature and Lightsensor +++++++++++++++++++++++

                                case 'only outside temperature': //only outside temperature
                                    _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                    mustValue = (`${shutterSettings[s].triggerState}`);
                                    mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                                    currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                                    if (currentValue === mustValue ||
                                        currentValue === mustValueTilted ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'off') ||
                                        (shutterSettings[s].triggerID == '')) {

                                        let outsideTemp = 0;
                                        let sunLight = 0;

                                        const _outsideTempState = await readSensor(shutterSettings[s].outsideTempSensor);
                                        outsideTemp = _outsideTempState?.val ? parseFloat(String(_outsideTempState.val)) : 0;

                                        // heatProtection - the shutter may move on from the sun protection height to heightDown.
                                        // currentAction is kept: if the shutter is not driven in this run (e.g. cloudy), the sun protection
                                        // must still be able to end later (#794)
                                        let heatActive = false;
                                        if (shutterSettings[s].heatProtection == true &&
                                            Number(shutterSettings[s].tempHeatProtection) < outsideTemp &&
                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown) {

                                            heatActive = true;
                                            heightDownSun = shutterSettings[s].heightDown;
                                            adapter.log.debug(`Heat Protection for ${shutterSettings[s].shutterName} is active`);
                                        } else {
                                            heightDownSun = shutterSettings[s].heightDownSun;
                                        }

                                        const _sunLight = await readSensor(shutterSettings[s].lightSensor);
                                        sunLight = _sunLight?.val ? parseFloat(String(_sunLight.val)) : 0;

                                        // bright again: stop a running end delay and also reset an expired one ('0') -
                                        // otherwise the next time it gets darker the sun protection ends without any delay
                                        if (shutterSettings[s].sunProtectEndtimerid != '' &&
                                            shutterSettings[s].lightSensor != '' &&
                                            Number(shutterSettings[s].valueLight) < sunLight) {

                                            if (shutterSettings[s].sunProtectEndtimerid != '0') {
                                                adapter.log.debug(`Stopping sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                adapter.clearTimeout(shutterSettings[s].sunProtectEndtimerid as unknown as ioBroker.Timeout);
                                            } else {
                                                adapter.log.debug(`Reset expired sunprotect delay for ${shutterSettings[s].shutterName}`);
                                            }
                                            shutterSettings[s].sunProtectEndtimerid = '';
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                (shutterSettings[s].lightSensor != '' &&
                                                    Number(shutterSettings[s].valueLight) < sunLight ||
                                                    shutterSettings[s].lightSensor == '') &&
                                                (shutterSettings[s].currentAction != 'sunProtect' || heatActive) &&
                                                shutterSettings[s].currentAction != 'OpenInSunProtect' &&
                                                shutterSettings[s].currentAction != 'Manu_Mode') {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                        if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                            convertShutter == false) ||
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                convertShutter == true)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            (isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) ||
                                                                (shutterSettings[s].heatProtection == true &&
                                                                    Number(shutterSettings[s].tempHeatProtection) < outsideTemp))) {

                                                            shutterSettings[s].currentAction = 'sunProtect';
                                                            shutterSettings[s].currentHeight = heightDownSun;
                                                            shutterSettings[s].lastAutoAction = 'down_Sunprotect';
                                                            shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun)); // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], parseFloat(String(heightDownSun)), nameDevice, 'Sunprotect #418');

                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is active`);
                                                            adapter.log.debug(`Temperature outside: ${outsideTemp} > ${shutterSettings[s].tempOutside} AND Light: ${sunLight} > ${shutterSettings[s].valueLight}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`);
                                                        } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightDown)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                            shutterSettings[s].currentAction != 'down' &&
                                                            shutterSettings[s].currentAction != 'middle' &&
                                                            shutterSettings[s].currentAction != 'Xmas' &&
                                                            shutterSettings[s].firstCompleteUp == true) { //check currentAction!=down here. If shutter is already closed sunProtect must not be set. Otherwise shutter will be opened again when sunProtect ends!
                                                            // Shutter closed. Set currentAction = sunProtect when sunProtect starts =>
                                                            // If shutter is opened automatically it can be opened in height heightDownSun directly
                                                            shutterSettings[s].currentAction = 'OpenInSunProtect';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`Set sunprotect mode for ${shutterSettings[s].shutterName}. Currently closed. Set to sunprotect if shutter will be opened automatically`);
                                                        } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown &&
                                                            shutterSettings[s].currentAction == '') {
                                                            // Shutter is in position = sunProtect. Maybe restart of adapter. sunProtect not set ->
                                                            // set sunProtect again
                                                            shutterSettings[s].currentAction = 'sunProtect';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Shutter is in position sunProtect. Reset mode sunProtect to cancel sunProtect automatically. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} HeightDownSun:${heightDownSun}`);
                                                        }
                                                    }
                                                } else {
                                                    shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                    shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                    adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (Number(shutterSettings[s].tempOutside) < outsideTemp &&
                                                (shutterSettings[s].lightSensor != '' &&
                                                    Number(shutterSettings[s].valueLight) < sunLight ||
                                                    shutterSettings[s].lightSensor == '') &&
                                                shutterSettings[s].triggerAction != 'sunProtect' &&
                                                shutterSettings[s].triggerAction != 'OpenInSunProtect' &&
                                                shutterSettings[s].triggerAction != 'Manu_Mode') {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                        if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                            convertShutter == false) ||
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                convertShutter == true)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) &&
                                                            shutterSettings[s].triggerAction != 'down' &&
                                                            shutterSettings[s].currentAction != 'middle' &&
                                                            shutterSettings[s].currentAction != 'Xmas') {

                                                            shutterSettings[s].triggerHeight = parseFloat(String(heightDownSun));
                                                            shutterSettings[s].triggerAction = 'sunProtect';

                                                            adapter.log.info(` Will sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`save new trigger height: ${heightDownSun}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                        }
                                                    }
                                                } else {
                                                    shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                    shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                    adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                }

                                            }
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyDown') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#7 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);
                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#7.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }
                                            if ((shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp)) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].currentAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].sunProtectEndtimerid = '';
                                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].currentAction = 'up';
                                                            shutterSettings[s].currentHeight = upHeight;
                                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'up';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #419');

                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active`);
                                                            adapter.log.debug(`Temperature outside: ${outsideTemp} < ${hysteresisOutside} OR Light: ${sunLight} < ${hysteresisLight}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${shutterSettings[s].heightUp}%`);
                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].sunProtectEndtimerid = ''
                                                            shutterSettings[s].currentAction = 'none';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            const hysteresisOutside = (((100 - Number(shutterSettings[s].hysteresisOutside)) / 100) * Number(shutterSettings[s].tempOutside)).toFixed(2);
                                            const hysteresisLight = (((100 - Number(shutterSettings[s].hysteresisLight)) / 100) * Number(shutterSettings[s].valueLight)).toFixed(2);

                                            if (shutterSettings[s].sunProtectEndtimerid === '' &&
                                                shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                (shutterSettings[s].currentAction == 'sunProtect' ||
                                                    (shutterSettings[s].currentAction == 'triggered' &&
                                                        shutterSettings[s].lastAutoAction == 'down_Sunprotect')) &&
                                                shutterSettings[s].KeepSunProtect === false) {

                                                adapter.log.debug(`#8 Started sunprotect end delay for ${shutterSettings[s].shutterName} with ${shutterSettings[s].sunProtectEndDely} minutes`);

                                                shutterSettings[s].sunProtectEndtimerid = adapter.setTimeout(async function () {
                                                    adapter.log.debug(`#8.1 End sunprotect delay for ${shutterSettings[s].shutterName}`);
                                                    shutterSettings[s].sunProtectEndtimerid = '0';
                                                }, Number(shutterSettings[s].sunProtectEndDely) * 60000) as unknown as ShutterValue; // timer handle stored in the shutter row (see note at top)
                                            }
                                            if ((shutterSettings[s].lightSensor != '' &&
                                                parseFloat(hysteresisLight) > sunLight &&
                                                shutterSettings[s].sunProtectEndtimerid === '0') ||
                                                (parseFloat(hysteresisOutside) > outsideTemp)) {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';
                                                            shutterSettings[s].sunProtectEndtimerid = '';

                                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                        } else if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(shutterSettings[s].heightUp)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightUp)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(`#5 Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].triggerHeight}% after is the value for up`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].sunProtectEndtimerid = ''
                                                            shutterSettings[s].triggerAction = 'none';
                                                            shutterSettings[s].sunProtectEndtimerid = '';

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                    }
                                    await driveDelay(drivesBefore);
                                    break;

                                //////////////////////////////////////////////////////////////////////////////////////////////////////

                                // ++++++++++++++++++++++++++++ sunprotect with inside temperature ++++++++++++++++++++++++++++++++++

                                case 'only inside temperature': //only inside temperature
                                    _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                                    mustValue = (`${shutterSettings[s].triggerState}`);
                                    mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                                    currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                                    if ((currentValue === mustValue ||
                                        currentValue === mustValueTilted) &&
                                        shutterSettings[s].tempSensor != '' ||
                                        (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].autoDrive != 'off' &&
                                            shutterSettings[s].tempSensor != '') ||
                                        (shutterSettings[s].triggerID == '' &&
                                            shutterSettings[s].tempSensor != '')) {

                                        let insideTemp = 0;

                                        const _insideTempState = await readSensor(shutterSettings[s].tempSensor);
                                        insideTemp = _insideTempState?.val ? parseFloat(String(_insideTempState.val)) : 0;

                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyUp') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            if (insideTemp > Number(shutterSettings[s].tempInside) &&
                                                shutterSettings[s].currentAction != 'sunProtect' &&
                                                shutterSettings[s].currentAction != 'OpenInSunProtect' &&
                                                shutterSettings[s].currentAction != 'Manu_Mode') {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                            convertShutter == false) ||
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                convertShutter == true)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight)) {

                                                            shutterSettings[s].currentAction = 'sunProtect';
                                                            shutterSettings[s].currentHeight = heightDownSun;
                                                            shutterSettings[s].lastAutoAction = 'down_Sunprotect';
                                                            shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun)); // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], parseFloat(String(heightDownSun)), nameDevice, 'Sunprotect #420');

                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is active`);
                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${heightDownSun}%`);
                                                        } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightDown)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                            shutterSettings[s].currentAction != 'down' &&
                                                            shutterSettings[s].currentAction != 'middle' &&
                                                            shutterSettings[s].currentAction != 'Xmas' &&
                                                            shutterSettings[s].firstCompleteUp == true) { //check currentAction!=down here. If shutter is already closed sunProtect must not be set. Otherwise shutter will be opened again when sunProtect ends!
                                                            // Shutter closed. Set currentAction = sunProtect when sunProtect starts =>
                                                            // If shutter is opened automatically it can be opened in height heightDownSun directly
                                                            shutterSettings[s].currentAction = 'OpenInSunProtect';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`Set sunprotect mode for ${shutterSettings[s].shutterName}. Currently closed. Set to sunprotect if shutter will be opened automatically`);
                                                        } else if (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) &&
                                                            // Shutter is in position = sunProtect. Maybe restart of adapter. sunProtect not set ->
                                                            // set sunProtect again
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightUp &&
                                                            shutterSettings[s].currentHeight != shutterSettings[s].heightDown &&
                                                            shutterSettings[s].currentAction == '') {

                                                            shutterSettings[s].currentAction = 'sunProtect';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`${shutterSettings[s].shutterName}: Shutter is in position sunProtect. Reset mode sunProtect to cancel sunProtect automatically. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} HeightDownSun:${heightDownSun}`);
                                                        }
                                                    }
                                                } else {
                                                    shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                    shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                    adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            if (insideTemp > Number(shutterSettings[s].tempInside) &&
                                                shutterSettings[s].triggerAction != 'sunProtect' &&
                                                shutterSettings[s].triggerAction != 'OpenInSunProtect' &&
                                                shutterSettings[s].triggerAction != 'Manu_Mode') {

                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                        adapter.log.debug(`${shutterSettings[s].shutterName}: Check basis for sunprotect. Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} > HeightDownSun: ${heightDownSun} AND Height:${Math.round(Number(_shutterState.val) / vRound) * vRound} == currentHeight:${shutterSettings[s].currentHeight} AND currentHeight:${shutterSettings[s].currentHeight} == heightUp:${shutterSettings[s].heightUp}`);

                                                        if (((Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound > parseFloat(String(heightDownSun)) &&
                                                            convertShutter == false) ||
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound < parseFloat(String(heightDownSun)) &&
                                                                convertShutter == true)) &&
                                                            Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)) &&
                                                            isUpHeight(shutterSettings[s], shutterSettings[s].currentHeight) &&
                                                            shutterSettings[s].triggerAction != 'down' &&
                                                            shutterSettings[s].currentAction != 'middle' &&
                                                            shutterSettings[s].currentAction != 'Xmas') {

                                                            shutterSettings[s].triggerAction = 'sunProtect';
                                                            shutterSettings[s].triggerHeight = parseFloat(String(heightDownSun));

                                                            adapter.log.info(` Will sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`save new trigger height: ${heightDownSun}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                                        }
                                                    }
                                                } else {
                                                    shutterSettings[s].alarmTriggerLevel = parseFloat(String(heightDownSun));
                                                    shutterSettings[s].alarmTriggerAction = 'sunProtect';

                                                    adapter.log.info(`SunProtect not moving down now due to active alarm: ${shutterSettings[s].shutterName} value: ${heightDownSun}%`);
                                                }
                                            }
                                        }
                                        if (currentValue === mustValue ||
                                            currentValue === mustValueTilted ||
                                            (currentValue != mustValue &&
                                                currentValue != mustValueTilted &&
                                                shutterSettings[s].autoDrive != 'onlyDown') ||
                                            (shutterSettings[s].triggerID == '')) {

                                            const hysteresisInside = (((100 - Number(shutterSettings[s].hysteresisInside)) / 100) * Number(shutterSettings[s].tempInside)).toFixed(2);

                                            if (insideTemp < parseFloat(hysteresisInside)) {
                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                                        if (shutterSettings[s].currentAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].currentAction = 'up';
                                                            shutterSettings[s].currentHeight = upHeight;
                                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                                            shutterSettings[s].alarmTriggerAction = 'up';

                                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #421');

                                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active`);
                                                            adapter.log.debug(`Sunprotect ${shutterSettings[s].shutterName} old height: ${shutterSettings[s].oldHeight}% new height: ${shutterSettings[s].heightUp}%`);
                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].currentAction = 'none';

                                                            await adapter.setStateAsync(`shutters.autoState.${nameDevice}`, { val: shutterSettings[s].currentAction, ack: true }).catch((e) => adapter.log.warn(e));

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                        if (currentValue != mustValue &&
                                            currentValue != mustValueTilted &&
                                            shutterSettings[s].driveAfterClose == true) {

                                            const hysteresisInside = (((100 - Number(shutterSettings[s].hysteresisInside)) / 100) * Number(shutterSettings[s].tempInside)).toFixed(2);

                                            if (insideTemp < parseFloat(hysteresisInside)) {
                                                if (pendingAlarm == false) {
                                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                                        if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].triggerAction == 'sunProtect' &&
                                                            shutterSettings[s].KeepSunProtect === false &&
                                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(shutterSettings[s].heightUp)) ||
                                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].heightUp)))) {

                                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                            shutterSettings[s].triggerAction = 'up';

                                                            adapter.log.info(`#6 Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].triggerHeight}% after is the value for up`);
                                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);
                                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);

                                                        } else if (shutterSettings[s].currentAction == 'OpenInSunProtect') {
                                                            shutterSettings[s].triggerAction = 'none';

                                                            adapter.log.debug(`OpenInSunProtect for ${shutterSettings[s].shutterName} is not longer active`);
                                                        }
                                                    }
                                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                                    shutterSettings[s].sunProtectEndtimerid = '';
                                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                                    shutterSettings[s].alarmTriggerAction = 'up';

                                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                                }
                                            }
                                        }
                                    }
                                    await driveDelay(drivesBefore);
                                    break;
                            }
                        }

                    }
                }
            }
            return (shutterSettings);
        }
    }

    //////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    // +++++++++++++++++ End of sunprotect with Elevationslimit +++++++++++++++

    if (shutterSettings) {
        const result = shutterSettings.filter((d) => (d.enabled === true || d.enabled === 'true') && usesSensor(d));

        const sunProtEndStart = parseInt(String(adapter.config.sunProtEndElevation));
        const sunProtEndStop = (adapter.config.sunProtEndElevation - 1);

        for (let i = 0; i < result.length; i++) {
            for (let s = 0; s < shutterSettings.length; s++) {
                if (shutterSettings[s].shutterName == result[i].shutterName) {
                    const drivesBefore = getDriveCount();

                    if (elevation <= sunProtEndStart &&
                        elevation >= sunProtEndStop &&
                        (shutterSettings[s].currentAction == 'sunProtect' ||
                            shutterSettings[s].currentAction == 'manu_sunProtect')) {

                        const nameDevice = shutterSettings[s].shutterName.replace(/[.;, ]/g, '_');
                        const heightDownSun = shutterSettings[s].heightDownSun;

                        let convertShutter = false;

                        if (parseFloat(String(shutterSettings[s].heightDown)) < parseFloat(String(shutterSettings[s].heightUp))) {
                            convertShutter = false;
                            adapter.log.debug(`${shutterSettings[s].shutterName} level conversion is disabled ...`);
                        } else if (parseFloat(String(shutterSettings[s].heightDown)) > parseFloat(String(shutterSettings[s].heightUp))) {
                            convertShutter = true;
                            adapter.log.debug(`${shutterSettings[s].shutterName} level conversion is enabled`);
                        }

                        const pendingAlarm = await checkPendingAlarm(adapter, shutterSettings[s]);

                        const _autoSunState = await adapter.getStateAsync(`shutters.autoSun.${nameDevice}`).catch((e) => adapter.log.warn(e));

                        if (_autoSunState?.val === true) {
                            const _triggerState = shutterSettings[s].triggerID != '' ? await adapter.getForeignStateAsync(shutterSettings[s].triggerID).catch((e) => adapter.log.warn(e)) : null;
                            const mustValue = (`${shutterSettings[s].triggerState}`);
                            const mustValueTilted = shutterSettings[s].triggerStateTilted == 'none' ? (`${shutterSettings[s].triggerState}`) : (`${shutterSettings[s].triggerStateTilted}`);
                            const currentValue = _triggerState?.val !== null && _triggerState?.val !== undefined ? (`${_triggerState.val}`) : '';

                            if ((currentValue === mustValue ||
                                currentValue === mustValueTilted) ||
                                (currentValue != mustValue &&
                                    currentValue != mustValueTilted &&
                                    shutterSettings[s].autoDrive != 'onlyDown' &&
                                    shutterSettings[s].autoDrive != 'off') ||
                                (shutterSettings[s].triggerID == '')) {

                                if (shutterSettings[s].sunProtectEndtimerid != '' && shutterSettings[s].sunProtectEndtimerid != '0') {
                                    adapter.log.debug(`Stopping sunprotect delay for ${shutterSettings[s].shutterName}`);
                                    adapter.clearTimeout(shutterSettings[s].sunProtectEndtimerid as unknown as ioBroker.Timeout);
                                    shutterSettings[s].sunProtectEndtimerid = '';
                                }
                                if (pendingAlarm == false) {
                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {
                                        if ((shutterSettings[s].currentAction == 'sunProtect' ||
                                            shutterSettings[s].currentAction == 'manu_sunProtect') &&
                                            shutterSettings[s].KeepSunProtect === false &&
                                            (Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(heightDownSun)) ||
                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                            shutterSettings[s].sunProtectEndtimerid = ''
                                            const upHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                            shutterSettings[s].currentAction = 'up';
                                            shutterSettings[s].currentHeight = upHeight;
                                            shutterSettings[s].lastAutoAction = 'up_Sunprotect_end';
                                            shutterSettings[s].alarmTriggerLevel = upHeight; // position to return to after an alarm
                                            shutterSettings[s].alarmTriggerAction = 'up';

                                            await setShutterState(adapter, shutterSettings, shutterSettings[s], upHeight, nameDevice, 'Sunprotect #422');

                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is completed`);
                                            adapter.log.debug(`last automatic Action for ${shutterSettings[s].shutterName}: ${shutterSettings[s].lastAutoAction}`);
                                            adapter.log.debug(`save current height: ${shutterSettings[s].currentHeight}%` + ` from ${shutterSettings[s].shutterName}`);
                                        }
                                    }
                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                    shutterSettings[s].sunProtectEndtimerid = '';
                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                    shutterSettings[s].alarmTriggerAction = 'none';

                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                }
                            }
                            if (currentValue != mustValue &&
                                currentValue != mustValueTilted &&
                                shutterSettings[s].driveAfterClose == true) {

                                if (shutterSettings[s].sunProtectEndtimerid != '' && shutterSettings[s].sunProtectEndtimerid != '0') {
                                    adapter.clearTimeout(shutterSettings[s].sunProtectEndtimerid as unknown as ioBroker.Timeout);
                                    shutterSettings[s].sunProtectEndtimerid = '';

                                    adapter.log.debug(`Stopping sunprotect delay for ${shutterSettings[s].shutterName}`);

                                }
                                if (pendingAlarm == false) {
                                    const _shutterState = await adapter.getForeignStateAsync(shutterSettings[s].name).catch((e) => adapter.log.warn(e));

                                    if (_shutterState?.val !== null && _shutterState?.val !== undefined) {

                                        if ((shutterSettings[s].triggerAction == 'sunProtect' ||
                                            shutterSettings[s].triggerAction == 'manu_sunProtect') &&
                                            shutterSettings[s].KeepSunProtect === false &&
                                            (parseFloat(String(shutterSettings[s].triggerHeight)) == parseFloat(String(heightDownSun)) ||
                                                Math.round(parseFloat(String(_shutterState.val)) / vRound) * vRound == parseFloat(String(shutterSettings[s].currentHeight)))) {

                                            shutterSettings[s].triggerHeight = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                            shutterSettings[s].triggerAction = 'up';
                                            shutterSettings[s].sunProtectEndtimerid = '';
                                            adapter.log.debug(`Sunprotect for ${shutterSettings[s].shutterName} is not active anymore`);
                                            adapter.log.info(` Will end sunprotect ID: ${shutterSettings[s].shutterName} value: ${heightDownSun}%` + ` after the window has been closed `);

                                            adapter.log.debug(`save new trigger height: ${shutterSettings[s].triggerHeight}%`);

                                            adapter.log.debug(`save new trigger action: ${shutterSettings[s].triggerAction}`);
                                            shutterSettings[s].sunProtectEndtimerid = ''
                                        }
                                    }
                                } else if (shutterSettings[s].alarmTriggerAction == 'sunProtect') {
                                    shutterSettings[s].sunProtectEndtimerid = '';
                                    shutterSettings[s].alarmTriggerLevel = await frostLimitedUpHeight(adapter, shutterSettings[s], parseFloat(String(shutterSettings[s].heightUp)));
                                    shutterSettings[s].alarmTriggerAction = 'none';

                                    adapter.log.info(`SunProtect not moving up now due to active alarm: ${shutterSettings[s].shutterName} value: ${shutterSettings[s].heightUp}%`);
                                }
                            }
                            await driveDelay(drivesBefore);
                        }
                    }
                }
            }
        }
        return (shutterSettings);
    }
}
