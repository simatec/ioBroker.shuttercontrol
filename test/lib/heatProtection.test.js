'use strict';

const { expect } = require('chai');
const { sunProtect } = require('../../build/lib/sunProtect.js');

const SHUTTER_ID = 'dev.s1.level';
const TEMP_ID = 'dev.outside.temperature';
const INSIDE_ID = 'dev.inside.temperature';
const LIGHT_ID = 'dev.outside.brightness';

/**
 * Builds an adapter mock with outside / inside temperature and a light sensor.
 *
 * @param {{ temp: number, inside?: number, light: number }} sensors current sensor values, can be changed between the runs
 * @returns {object} adapter mock, the driven values are collected in `writes`
 */
function adapterMock(sensors) {
    const writes = [];
    return {
        writes,
        config: {
            driveDelayUpAstro: 0,
            shutterStateRound: 1,
            sunProtEndElevation: 0,
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFire: '',
        },
        log: { info: () => { }, debug: () => { }, warn: () => { }, error: () => { } },
        delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        setTimeout: (cb, ms, ...args) => setTimeout(cb, ms, ...args),
        clearTimeout: (timer) => clearTimeout(timer),
        async getStateAsync() {
            return { val: true, ack: true }; // shutters.autoSun.*
        },
        async getForeignStateAsync(id) {
            if (id === TEMP_ID) {
                return { val: sensors.temp, ack: true };
            }
            if (id === INSIDE_ID) {
                return { val: sensors.inside, ack: true };
            }
            if (id === LIGHT_ID) {
                return { val: sensors.light, ack: true };
            }
            if (id === SHUTTER_ID) {
                return { val: writes.length ? writes[writes.length - 1] : 30, ack: true };
            }
            return null;
        },
        async setForeignStateAsync(id, val) {
            writes.push(val);
        },
        async setStateAsync() { },
    };
}

/**
 * @param {object} [overrides] properties to overwrite
 * @returns {object[]} one shutter in sun protection (30 %) with heat protection above 30 °C
 */
function shutterInSunProtect(overrides) {
    return [Object.assign({
        shutterName: 'S1',
        name: SHUTTER_ID,
        enabled: true,
        type: 'only outside temperature',
        triggerID: '',
        autoDrive: 'onlyDown',
        driveAfterClose: false,
        outsideTempSensor: TEMP_ID,
        tempSensor: '',
        lightSensor: LIGHT_ID,
        tempOutside: 20,
        hysteresisOutside: 5,
        tempInside: 22,
        hysteresisInside: 5,
        valueLight: 100,
        hysteresisLight: 50,
        heightUp: 100,
        heightDown: 0,
        heightDownSun: 30,
        currentHeight: 30,
        currentAction: 'sunProtect',
        lastAutoAction: 'down_Sunprotect',
        KeepSunProtect: false,
        heatProtection: true,
        tempHeatProtection: 30,
        sunProtectEndDely: 0.001, // 60 ms
        sunProtectEndtimerid: '',
    }, overrides)];
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Evening: cool and dark - runs sunProtect until the end delay has expired and the sun protection ended.
 *
 * @param {object} adapter adapter mock
 * @param {object[]} settings shutter settings
 * @param {object} sensors sensor values of the mock
 */
async function evening(adapter, settings, sensors) {
    Object.assign(sensors, { temp: 15, inside: 18, light: 20 });
    await sunProtect(adapter, 30, 180, settings);
    await wait(100);
    await sunProtect(adapter, 30, 180, settings);
}

describe('sunProtect => heat protection (#794)', function () {
    // every run of sunProtect waits 2 s before it starts
    this.timeout(30000);

    it('drives to the closed position when it is hot and sunny, and ends the sun protection later', async () => {
        const sensors = { temp: 32, light: 500 };
        const adapter = adapterMock(sensors);
        const settings = shutterInSunProtect();

        await sunProtect(adapter, 30, 180, settings);
        expect(adapter.writes).to.deep.equal([0]);
        expect(settings[0].currentAction).to.equal('sunProtect');

        await evening(adapter, settings, sensors);
        expect(adapter.writes).to.deep.equal([0, 100]);
    });

    it('keeps the sun protection when it is hot but cloudy, so it can end later', async () => {
        const sensors = { temp: 32, light: 20 };
        const adapter = adapterMock(sensors);
        const settings = shutterInSunProtect();

        await sunProtect(adapter, 30, 180, settings);
        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('sunProtect');

        await evening(adapter, settings, sensors);
        expect(adapter.writes).to.deep.equal([100]);
        expect(settings[0].currentAction).to.equal('up');
    });

    it('still drives to the closed position when the sun comes out later while it is hot', async () => {
        const sensors = { temp: 32, light: 20 };
        const adapter = adapterMock(sensors);
        const settings = shutterInSunProtect();

        await sunProtect(adapter, 30, 180, settings);
        expect(adapter.writes).to.deep.equal([]);

        sensors.light = 500;
        await sunProtect(adapter, 30, 180, settings);
        expect(adapter.writes).to.deep.equal([0]);
        expect(settings[0].currentAction).to.equal('sunProtect');
    });

    it('keeps the sun protection with inside temperature too ("in- & outside temperature")', async () => {
        const sensors = { temp: 32, inside: 21.5, light: 500 }; // hot outside, the room is below 22 °C but above the hysteresis (20.9 °C)
        const adapter = adapterMock(sensors);
        const settings = shutterInSunProtect({ type: 'in- & outside temperature', tempSensor: INSIDE_ID });

        await sunProtect(adapter, 30, 180, settings);
        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('sunProtect');

        await evening(adapter, settings, sensors);
        expect(adapter.writes).to.deep.equal([100]);
    });
});
