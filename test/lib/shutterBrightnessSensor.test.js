'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { expect } = require('chai');
const sinon = require('sinon');
const { shutterBrightnessSensor, isInNightPosition, brightnessState, getBrightnessLimit, addBrightnessValues, countMissingBrightnessValues, isBrightnessDownForAll } = require('../../build/lib/shutterBrightnessSensor.js');

const SHUTTER_ID = 'shelly.0.shutter.position';
const WINDOW_ID = 'zigbee.0.window.opened';

/**
 * Builds an adapter mock: brightness up is possible all day (up time 00:00, down time 23:59), autoUp is on.
 *
 * @param {number} position current position of the shutter
 * @returns {object} adapter mock, the driven values are collected in `writes`
 */
function adapterMock(position) {
    const writes = [];

    return {
        writes,
        config: {
            shutterStateRound: 1,
            driveDelayUpAstro: 0,
            lightsensorDown: 400,
            lightsensorUp: 500,
            lightsensorUpTime: '00:00',
            lightsensorDownTime: '23:59',
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFrost: '',
            alarmFire: '',
        },
        log: { info: () => { }, debug: () => { }, warn: () => { }, error: () => { } },
        async getStateAsync(id) {
            if (id.startsWith('shutters.autoUp.')) {
                return { val: true, ack: true };
            }
            return null;
        },
        async getForeignStateAsync(id) {
            if (id === WINDOW_ID) {
                return { val: true, ack: true }; // window open
            }
            if (id === SHUTTER_ID) {
                return { val: writes.length ? writes[writes.length - 1] : position, ack: true };
            }
            return null;
        },
        async setForeignStateAsync(id, val) {
            writes.push(val);
        },
        async setStateAsync() { },
        delay: () => Promise.resolve(),
        setTimeout: () => undefined,
        clearTimeout: () => { },
    };
}

/**
 * @param {object} [overrides] properties to overwrite
 * @returns {object[]} one shutter of type lightsensor, without window sensor
 */
function shutters(overrides) {
    return [Object.assign({
        enabled: true,
        shutterName: 'S1',
        name: SHUTTER_ID,
        typeUp: 'lightsensor',
        typeDown: 'lightsensor',
        triggerID: '',
        triggerState: 'none',
        triggerStateTilted: 'none',
        autoDrive: 'off',
        heightUp: '100',
        heightDown: '0',
        heightDownSun: '30',
        currentHeight: 0,
        currentAction: 'down',
        triggerAction: 'down',
        lastAutoAction: 'Down_Brightness',
    }, overrides)];
}

/**
 * The time windows of the light sensor depend on the time of day: the tests of a describe block run at noon.
 */
function atNoon() {
    let clock;
    before(() => {
        clock = sinon.useFakeTimers({ now: new Date(2026, 0, 15, 12, 0), toFake: ['Date'] });
    });
    after(() => clock.restore());
}

describe('brightness sensor: up only from the night position (#794)', () => {
    atNoon();

    it('opens a shutter that was closed for the night', async () => {
        const adapter = adapterMock(0);
        const settings = shutters();

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([100]);
        expect(settings[0].currentAction).to.equal('up');
        expect(settings[0].lastAutoAction).to.equal('up_Brightness');
    });

    it('opens a closed shutter with pending sun protection to the sun protection height', async () => {
        const adapter = adapterMock(0);
        const settings = shutters({ currentAction: 'OpenInSunProtect' });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([30]);
        expect(settings[0].currentAction).to.equal('sunProtect');
    });

    it('does not move a shutter in heat protection (sun protection closed it completely)', async () => {
        const adapter = adapterMock(0);
        const settings = shutters({ currentAction: 'sunProtect', lastAutoAction: 'down_Sunprotect', currentHeight: 0 });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('sunProtect');
    });

    it('does not overwrite a manual position during the day', async () => {
        const adapter = adapterMock(50);
        const settings = shutters({ currentAction: 'Manu_Mode', lastAutoAction: 'up_Sunprotect_end', currentHeight: 100 });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('Manu_Mode');
    });

    it('opens a closed shutter after the nightly reset of all actions to none (02:30)', async () => {
        const adapter = adapterMock(0);
        const settings = shutters({ currentAction: 'none', triggerAction: 'none', lastAutoAction: 'none', currentHeight: 0 });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([100]);
        expect(settings[0].currentAction).to.equal('up');
    });

    it('does not move an open shutter after the nightly reset', async () => {
        const adapter = adapterMock(100);
        const settings = shutters({ currentAction: 'none', triggerAction: 'none', lastAutoAction: 'none', currentHeight: 100 });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('none');
    });

    it('keeps an open window: only stores the up position for when the window closes', async () => {
        const adapter = adapterMock(30);
        const settings = shutters({
            currentAction: 'triggered',
            triggerAction: 'down',
            triggerID: WINDOW_ID,
            triggerState: 'false',
            autoDrive: 'off',
            driveAfterClose: true,
            currentHeight: 30,
        });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('triggered');
        expect(settings[0].triggerAction).to.equal('up');
        expect(settings[0].triggerHeight).to.equal(100);
    });

    it('opens in the morning also after a manual change during the night', async () => {
        const adapter = adapterMock(20);
        const settings = shutters({ currentAction: 'Manu_Mode', lastAutoAction: 'Down_Brightness' });

        await shutterBrightnessSensor(adapter, 1000, settings, {});

        expect(adapter.writes).to.deep.equal([100]);
    });
});

describe('isInNightPosition', () => {
    it('uses the action before the window was opened while the shutter is triggered', () => {
        expect(isInNightPosition({ currentAction: 'triggered', triggerAction: 'down', lastAutoAction: 'up_Brightness' })).to.equal(true);
        expect(isInNightPosition({ currentAction: 'triggered', triggerAction: 'sunProtect', lastAutoAction: 'down_Sunprotect' })).to.equal(false);
    });

    it('is false for an open shutter', () => {
        expect(isInNightPosition({ currentAction: 'up', triggerAction: 'up', lastAutoAction: 'up_Brightness' })).to.equal(false);
    });

    it('decides by the position when no action is known (nightly reset, fresh install)', () => {
        const base = { triggerAction: 'none', lastAutoAction: 'none', heightUp: '100', heightDownSun: '30' };
        expect(isInNightPosition({ ...base, currentAction: 'none', currentHeight: 0 })).to.equal(true);
        expect(isInNightPosition({ ...base, currentAction: 'none', currentHeight: '100' })).to.equal(false);
        expect(isInNightPosition({ ...base, currentAction: 'none', currentHeight: 30 })).to.equal(false);
        expect(isInNightPosition({ ...base, currentAction: undefined, lastAutoAction: undefined, currentHeight: 0 })).to.equal(true);
    });
});

/**
 * Adapter mock with several shutters: `positions` holds the position per shutter object ID.
 *
 * @param {'down'|'up'} mode 'down': only the down time window is valid (down time 00:00), 'up': only the up time window
 * @param {Record<string, number>} positions start position per shutter object ID
 * @returns {object} adapter mock, the driven values are collected per object ID in `writes`
 */
function multiAdapterMock(mode, positions) {
    const writes = {};

    return {
        writes,
        config: {
            shutterStateRound: 1,
            driveDelayUpAstro: 0,
            lightsensorDown: 400,
            lightsensorUp: 500,
            lightsensorUpTime: '00:00',
            lightsensorDownTime: mode === 'down' ? '00:00' : '23:59',
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFrost: '',
            alarmFire: '',
        },
        log: { info: () => { }, debug: () => { }, warn: () => { }, error: () => { } },
        async getStateAsync(id) {
            if (id.startsWith('shutters.autoUp.') || id.startsWith('shutters.autoDown.')) {
                return { val: true, ack: true };
            }
            return null;
        },
        async getForeignStateAsync(id) {
            if (id in positions) {
                return { val: writes[id] ? writes[id][writes[id].length - 1] : positions[id], ack: true };
            }
            return null;
        },
        async setForeignStateAsync(id, val) {
            (writes[id] = writes[id] || []).push(val);
        },
        async setStateAsync() { },
        delay: () => Promise.resolve(),
        setTimeout: () => undefined,
        clearTimeout: () => { },
    };
}

/**
 * @param {string} name name of the shutter, the object ID is `<name>.level`
 * @param {object} overrides properties to overwrite
 * @returns {object} shutter of type lightsensor, open, without window sensor
 */
function openShutter(name, overrides) {
    return Object.assign({
        enabled: true,
        shutterName: name,
        name: `${name}.level`,
        typeUp: 'lightsensor',
        typeDown: 'lightsensor',
        triggerID: '',
        triggerState: 'none',
        triggerStateTilted: 'none',
        autoDrive: 'off',
        heightUp: '100',
        heightDown: '0',
        heightDownSun: '30',
        triggerDrive: '100',
        currentHeight: 100,
        currentAction: 'up',
        triggerAction: 'up',
        lastAutoAction: 'up_Brightness',
        inSummerNotDown: false,
        useXmasLevel: false,
        betweenPosition: false,
    }, overrides);
}

describe('brightness sensor: brightness values per shutter (#832)', () => {
    atNoon();

    it('closes every shutter at its own brightness value', async () => {
        const adapter = multiAdapterMock('down', { 'street.level': 100, 'garden.level': 100 });
        const settings = [
            openShutter('street', { lightValueDown: '500' }),
            openShutter('garden', { lightValueDown: '300' }),
        ];

        // 450 lux: only the street side is below its value
        let down = brightnessState(adapter, 450, settings);
        await shutterBrightnessSensor(adapter, 450, settings, {});
        expect(adapter.writes).to.deep.equal({ 'street.level': [0] });
        expect(settings[0].lastAutoAction).to.equal('Down_Brightness');
        expect(settings[1].currentAction).to.equal('up');

        // 280 lux: now the garden side, the street side is not driven again
        await shutterBrightnessSensor(adapter, 280, settings, down);
        expect(adapter.writes).to.deep.equal({ 'street.level': [0], 'garden.level': [0] });

        // the brightness stays below both values: no further drive, also after a manual opening
        down = brightnessState(adapter, 280, settings);
        expect(down).to.deep.equal({ street: true, garden: true });
        adapter.writes['street.level'].push(100);
        await shutterBrightnessSensor(adapter, 250, settings, down);
        expect(adapter.writes).to.deep.equal({ 'street.level': [0, 100], 'garden.level': [0] });
    });

    it('uses the global value for a shutter without own value', async () => {
        const adapter = multiAdapterMock('down', { 'a.level': 100, 'b.level': 100 });
        const settings = [openShutter('a', { lightValueDown: '' }), openShutter('b')];

        await shutterBrightnessSensor(adapter, 401, settings, {});
        expect(adapter.writes).to.deep.equal({});

        await shutterBrightnessSensor(adapter, 400, settings, {});
        expect(adapter.writes).to.deep.equal({ 'a.level': [0], 'b.level': [0] });
    });

    it('opens every shutter at its own brightness value', async () => {
        const adapter = multiAdapterMock('up', { 'street.level': 0, 'garden.level': 0 });
        const closed = { currentHeight: 0, currentAction: 'down', triggerAction: 'down', lastAutoAction: 'Down_Brightness' };
        const settings = [
            openShutter('street', { ...closed, lightValueUp: '800' }),
            openShutter('garden', { ...closed, lightValueUp: '450' }),
        ];

        await shutterBrightnessSensor(adapter, 600, settings, {});
        expect(adapter.writes).to.deep.equal({ 'garden.level': [100] });

        await shutterBrightnessSensor(adapter, 900, settings, {});
        expect(adapter.writes).to.deep.equal({ 'garden.level': [100], 'street.level': [100] });
    });

    it('closes and opens at negative values, e.g. with the elevation of the sun as sensor (#990)', async () => {
        const adapter = multiAdapterMock('down', { 'a.level': 100, 'global.level': 100 });
        adapter.config.lightsensorDown = -6;
        adapter.config.lightsensorUp = -5;
        const settings = [openShutter('a', { lightValueDown: '-6', lightValueUp: '-5' }), openShutter('global')];

        await shutterBrightnessSensor(adapter, -5.9, settings, {});
        expect(adapter.writes).to.deep.equal({});
        await shutterBrightnessSensor(adapter, -6, settings, {});
        expect(adapter.writes).to.deep.equal({ 'a.level': [0], 'global.level': [0] });

        adapter.config.lightsensorDownTime = '23:59';
        await shutterBrightnessSensor(adapter, -5.5, settings, brightnessState(adapter, -5.5, settings));
        expect(adapter.writes).to.deep.equal({ 'a.level': [0], 'global.level': [0] });
        await shutterBrightnessSensor(adapter, -4.9, settings, {});
        expect(adapter.writes).to.deep.equal({ 'a.level': [0, 100], 'global.level': [0, 100] });
    });

    it('the shutter dialog does not recommend a minimum for the brightness values (#990)', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../src-admin/src/Components/ShutterEditDialog.tsx'), 'utf8');
        for (const attr of ['lightValueUp', 'lightValueDown']) {
            const field = source.match(new RegExp(`\\{\\s*attr: '${attr}',[^{}]*`));
            expect(field, attr).to.not.equal(null);
            expect(field[0], attr).to.not.match(/^\s*min:/m);
        }
    });

    it('getBrightnessLimit falls back to the global value', () => {
        const adapter = multiAdapterMock('down', {});
        expect(getBrightnessLimit(adapter, { lightValueDown: '250' }, 'down')).to.equal(250);
        expect(getBrightnessLimit(adapter, { lightValueDown: 0 }, 'down')).to.equal(0);
        expect(getBrightnessLimit(adapter, { lightValueDown: '' }, 'down')).to.equal(400);
        expect(getBrightnessLimit(adapter, { lightValueDown: 'abc' }, 'down')).to.equal(400);
        expect(getBrightnessLimit(adapter, {}, 'up')).to.equal(500);
        expect(getBrightnessLimit(adapter, { lightValueUp: '1200' }, 'up')).to.equal(1200);
    });

    it('takes over the global values into shutters of older configurations', () => {
        const events = [
            { shutterName: 'old' },
            { shutterName: 'own', lightValueDown: '300', lightValueUp: '700' },
            { shutterName: 'empty', lightValueDown: '', lightValueUp: '' },
        ];
        expect(addBrightnessValues(events, 400, 500)).to.deep.equal([
            { shutterName: 'old', lightValueDown: '400', lightValueUp: '500' },
            { shutterName: 'own', lightValueDown: '300', lightValueUp: '700' },
            { shutterName: 'empty', lightValueDown: '', lightValueUp: '' },
        ]);
        // the configuration itself is not changed
        expect(events[0]).to.deep.equal({ shutterName: 'old' });
    });

    it('migrates only once: after the migration no shutter misses a value (no restart loop)', () => {
        const events = [{ shutterName: 'old' }, null, { shutterName: 'own', lightValueDown: '300', lightValueUp: '' }];
        expect(countMissingBrightnessValues(events)).to.equal(1);
        expect(countMissingBrightnessValues(addBrightnessValues(events, 400, 500))).to.equal(0);
        expect(countMissingBrightnessValues(addBrightnessValues(events, undefined, null))).to.equal(0);
        expect(addBrightnessValues(events, undefined, null)[0]).to.deep.equal({ shutterName: 'old', lightValueDown: '', lightValueUp: '' });
        expect(countMissingBrightnessValues(undefined)).to.equal(0);
        expect(countMissingBrightnessValues([])).to.equal(0);
    });

    it('isBrightnessDownForAll is only true if all shutters are below their value', () => {
        expect(isBrightnessDownForAll({})).to.equal(false);
        expect(isBrightnessDownForAll({ a: true, b: false })).to.equal(false);
        expect(isBrightnessDownForAll({ a: true, b: true })).to.equal(true);
    });
});
