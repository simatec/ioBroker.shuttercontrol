'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const schedule = require('node-schedule');
const { shutterUpLiving } = require('../../build/lib/shutterUpLiving.js');
const { shutterUpSleep } = require('../../build/lib/shutterUpSleep.js');
const { shutterUpChildren } = require('../../build/lib/shutterUpChildren.js');
const { shutterSunriseSunset } = require('../../build/lib/shutterSunriseSunset.js');
const { shutterGoldenHour } = require('../../build/lib/shutterGoldenHour.js');
const { shutterBrightnessSensor } = require('../../build/lib/shutterBrightnessSensor.js');
const { buttonAction } = require('../../build/lib/buttonAction.js');
const { shutterAlarm, isUpHeight, takeOverManualHeight, resetFrostUpHeight, isFrostUpLevelMissing } = require('../../build/lib/shutterAlarm.js');
const { sunProtect } = require('../../build/lib/sunProtect.js');
const { triggerChange } = require('../../build/lib/triggerChange.js');

const SHUTTER_ID = 'shelly.0.shutter.position';
const FROST_ID = '0_userdata.0.frost';
const WINDOW_ID = 'zigbee.0.window.opened';
const TEMP_ID = 'dev.outside.temperature';
const LIGHT_ID = 'dev.outside.brightness';

/**
 * Builds an adapter mock with one shutter. The values in `states` can be changed between the drives; a drive changes
 * the position of the shutter.
 *
 * @param {object} [states] start values: position, frost, window, temp, light
 * @param {object} [config] settings to overwrite
 * @returns {object} adapter mock, driven values in `writes`
 */
function adapterMock(states, config) {
    const writes = [];
    const adapter = {
        writes,
        states: Object.assign({ position: 80, frost: true, window: false, temp: 25, light: 20 }, states),
        config: Object.assign({
            driveDelayUpLiving: 0,
            driveDelayUpSleep: 0,
            driveDelayUpChildren: 0,
            driveDelayUpAstro: 0,
            noGoTime: 0,
            shutterStateRound: 1,
            sunProtEndElevation: 0,
            betweenPositionTime: '00:00',
            lightsensorDown: 400,
            lightsensorUp: 500,
            lightsensorUpTime: '00:00',
            lightsensorDownTime: '18:00',
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFrost: FROST_ID,
            alarmFire: '',
            alarmFrostLevel: 80,
            alarmFrostLevelUpEnable: true,
            alarmFrostLevelUp: 90,
        }, config),
        log: { info: () => { }, debug: () => { }, warn: () => { }, error: () => { } },
        async getStateAsync(id) {
            return id.startsWith('shutters.auto') ? { val: true, ack: true } : null;
        },
        async getForeignStateAsync(id) {
            const val = {
                [SHUTTER_ID]: adapter.states.position,
                [FROST_ID]: adapter.states.frost,
                [WINDOW_ID]: adapter.states.window,
                [TEMP_ID]: adapter.states.temp,
                [LIGHT_ID]: adapter.states.light,
            }[id];
            return val === undefined ? null : { val, ack: true, lc: 0 };
        },
        async setForeignStateAsync(id, val) {
            writes.push(val);
            adapter.states.position = val;
        },
        async setStateAsync() { },
        delay: () => Promise.resolve(),
        setTimeout: () => undefined,
        clearTimeout: () => { },
    };
    return adapter;
}

/**
 * @param {object} [overrides] properties to overwrite
 * @returns {object[]} one shutter without window contact, closed for the night to the frost height (80 %)
 */
function shutters(overrides) {
    return [Object.assign({
        enabled: true,
        shutterName: 'S1',
        name: SHUTTER_ID,
        typeUp: 'living',
        typeDown: 'lightsensor',
        type: 'only outside temperature',
        heightUp: '100',
        heightDown: '0',
        heightDownSun: '30',
        triggerID: '',
        triggerState: 'false',
        triggerStateTilted: 'none',
        triggerDrive: '100',
        triggerDriveTildet: '100',
        triggerChange: 'off',
        autoDrive: 'off',
        driveAfterClose: false,
        enableAlarmFrost: true,
        outsideTempSensor: TEMP_ID,
        lightSensor: LIGHT_ID,
        tempOutside: 20,
        hysteresisOutside: 5,
        valueLight: 100,
        hysteresisLight: 50,
        heatProtection: false,
        KeepSunProtect: false,
        sunProtectEndDely: 0,
        sunProtectEndtimerid: '',
        currentAction: 'frost',
        currentHeight: 80,
        triggerAction: 'frost',
        triggerHeight: 80,
        lastAutoAction: 'Down_Brightness',
        alarmTriggerLevel: 0,
        alarmTriggerAction: 'down',
    }, overrides)];
}

/**
 * Runs a planned job once and waits until it has checked the shutter.
 *
 * @param {string} name name of the job
 */
async function runJob(name) {
    const job = schedule.scheduledJobs[name];
    expect(job, `${name} is planned`).to.exist;
    try {
        job.invoke();
        // all mocks resolve immediately, the drive loop is done after a few turns of the event loop
        for (let i = 0; i < 20; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    } finally {
        schedule.cancelJob(name);
    }
}

/**
 * @param {object} adapter adapter mock
 * @param {object[]} settings shutter settings
 * @param {number} hour hour of the day
 * @param {number} brightness brightness value
 */
async function runBrightness(adapter, settings, hour, brightness) {
    const clock = sinon.useFakeTimers({ now: new Date(2026, 0, 15, hour, 0), toFake: ['Date'] });
    try {
        await shutterBrightnessSensor(adapter, brightness, settings, {});
    } finally {
        clock.restore();
    }
}

const UP_DRIVES = {
    living: {
        typeUp: 'living',
        run: async (adapter, settings) => {
            await shutterUpLiving(adapter, '07:00', false, settings);
            await runJob('shutterUpLiving');
        },
    },
    sleep: {
        typeUp: 'sleep',
        run: async (adapter, settings) => {
            await shutterUpSleep(adapter, '07:00', 0, false, settings);
            await runJob('shutterUpSleep');
        },
    },
    children: {
        typeUp: 'children',
        run: async (adapter, settings) => {
            await shutterUpChildren(adapter, '07:00', 0, false, settings);
            await runJob('shutterUpChildren');
        },
    },
    sunrise: {
        typeUp: 'sunrise',
        run: async (adapter, settings) => {
            await shutterSunriseSunset(adapter, '07:00', '', settings);
            await runJob('shutterUpSunrise');
        },
    },
    'golden hour': {
        typeUp: 'goldenhour End',
        run: async (adapter, settings) => {
            await shutterGoldenHour(adapter, '07:00', '', settings);
            await runJob('shutterUpGoldenHourEnd');
        },
    },
    'brightness sensor': {
        typeUp: 'lightsensor',
        run: (adapter, settings) => runBrightness(adapter, settings, 9, 1000),
    },
};

const upLiving = UP_DRIVES.living.run;

/**
 * @param {object} adapter adapter mock
 * @param {object[]} settings shutter settings
 */
async function endFrost(adapter, settings) {
    adapter.states.frost = false;
    await shutterAlarm(adapter, 'alarmFrost', settings);
}

describe('frost alarm height up (#282)', () => {
    for (const [name, drive] of Object.entries(UP_DRIVES)) {
        describe(`up drive: ${name}`, () => {
            it('opens only up to the frost height up and stays there when the frost alarm ends', async () => {
                const adapter = adapterMock();
                const settings = shutters({ typeUp: drive.typeUp });

                await drive.run(adapter, settings);
                expect(adapter.writes).to.deep.equal([90]);
                expect(settings[0].currentHeight).to.equal(90);
                expect(settings[0].currentAction).to.equal('up');

                await endFrost(adapter, settings);
                expect(adapter.writes).to.deep.equal([90]);
                expect(settings[0].currentAction).to.equal('up');
            });

            it('opens completely without the option and stays open when the frost alarm ends', async () => {
                const adapter = adapterMock({}, { alarmFrostLevelUpEnable: false });
                const settings = shutters({ typeUp: drive.typeUp });

                await drive.run(adapter, settings);
                await endFrost(adapter, settings);

                expect(adapter.writes).to.deep.equal([100]);
            });
        });
    }

    describe('limit', () => {
        it('opens completely when the frost alarm is not active', async () => {
            const adapter = adapterMock({ position: 0, frost: false });

            await upLiving(adapter, shutters({ currentHeight: 0, currentAction: 'down' }));

            expect(adapter.writes).to.deep.equal([100]);
        });

        it('opens completely when the frost alarm is not enabled for the shutter', async () => {
            const adapter = adapterMock();

            await upLiving(adapter, shutters({ enableAlarmFrost: false }));

            expect(adapter.writes).to.deep.equal([100]);
        });

        it('does not move a shutter that is already more open than the frost height up', async () => {
            const adapter = adapterMock({ position: 95 });

            await upLiving(adapter, shutters());

            expect(adapter.writes).to.deep.equal([]);
        });

        it('limits shutters with inverted heights (0 = open)', async () => {
            const adapter = adapterMock({ position: 100 }, { alarmFrostLevel: 20, alarmFrostLevelUp: 10 });

            await upLiving(adapter, shutters({ heightUp: '0', heightDown: '100', currentHeight: 100 }));

            expect(adapter.writes).to.deep.equal([10]);
        });

        it('is rounded towards closed', async () => {
            const adapter = adapterMock({}, { shutterStateRound: 10, alarmFrostLevelUp: 95 });
            await upLiving(adapter, shutters());
            expect(adapter.writes).to.deep.equal([90]);

            const inverted = adapterMock({ position: 20 }, { shutterStateRound: 10, alarmFrostLevel: 20, alarmFrostLevelUp: 5 });
            await upLiving(inverted, shutters({ heightUp: '0', heightDown: '100', currentHeight: 20 }));
            expect(inverted.writes).to.deep.equal([10]);
        });

        it('reports a missing height', () => {
            expect(isFrostUpLevelMissing({ alarmFrostLevelUpEnable: true, alarmFrostLevelUp: null })).to.equal(true);
            expect(isFrostUpLevelMissing({ alarmFrostLevelUpEnable: true, alarmFrostLevelUp: 90 })).to.equal(false);
            expect(isFrostUpLevelMissing({ alarmFrostLevelUpEnable: false, alarmFrostLevelUp: null })).to.equal(false);
        });

        it('opens completely with the next up drive without frost', async () => {
            const adapter = adapterMock();
            const settings = shutters();

            await upLiving(adapter, settings);
            await endFrost(adapter, settings);
            await upLiving(adapter, settings);

            expect(adapter.writes).to.deep.equal([90, 100]);
            expect(isUpHeight(settings[0], 100)).to.equal(true);
            expect(isUpHeight(settings[0], 90)).to.equal(false);
        });
    });

    describe('closing in the evening with the brightness sensor', () => {
        it('closes after the frost alarm has ended', async () => {
            const adapter = adapterMock();
            const settings = shutters();

            await upLiving(adapter, settings);
            await endFrost(adapter, settings);
            await runBrightness(adapter, settings, 20, 10);

            expect(adapter.writes).to.deep.equal([90, 0]);
            // closed: the limited height does not count as open any more
            expect(isUpHeight(settings[0], 90)).to.equal(false);
        });

        it('closes to the frost height while the frost alarm is still active', async () => {
            const adapter = adapterMock();
            const settings = shutters();

            await upLiving(adapter, settings);
            await runBrightness(adapter, settings, 20, 10);

            expect(adapter.writes).to.deep.equal([90, 80]);
        });

        it('saves the down drive while the window is open (driveAfterClose)', async () => {
            const adapter = adapterMock();
            const settings = shutters({ triggerID: WINDOW_ID, driveAfterClose: true });

            await upLiving(adapter, settings);
            await endFrost(adapter, settings);
            adapter.states.window = true;
            await runBrightness(adapter, settings, 20, 10);

            expect(adapter.writes).to.deep.equal([90]);
            expect(settings[0].triggerHeight).to.equal(0);
            expect(settings[0].triggerAction).to.equal('down');
        });

        it('does not move a shutter that was moved to another height', async () => {
            const adapter = adapterMock();
            const settings = shutters();

            await upLiving(adapter, settings);
            await endFrost(adapter, settings);
            adapter.states.position = 60;
            await runBrightness(adapter, settings, 20, 10);

            expect(adapter.writes).to.deep.equal([90]);
        });
    });

    describe('sun protection', () => {
        // the shutter faces south, the sun is in the south
        const types = {
            'in- & outside temperature': {},
            'in- & outside temperature and direction': {},
            'outside temperature and direction': {},
            'only direction': { lightSensor: '' },
            'only outside temperature': {},
            'only inside temperature': {},
        };
        for (const [type, overrides] of Object.entries(types)) {
            it(`starts after a limited up drive and ends at the limit while frost is active: ${type}`, async () => {
                const adapter = adapterMock({ light: 500 });
                const settings = shutters(Object.assign({
                    type,
                    direction: 180,
                    directionRange: 50,
                    elevation: 8,
                    tempSensor: TEMP_ID,
                    tempInside: 20,
                    hysteresisInside: 5,
                }, overrides));

                await upLiving(adapter, settings);
                await sunProtect(adapter, 30, 180, settings);
                expect(adapter.writes, 'start').to.deep.equal([90, 30]);
                expect(settings[0].currentAction).to.equal('sunProtect');

                adapter.states.temp = 5;
                await sunProtect(adapter, 30, 250, settings);
                expect(adapter.writes, 'end').to.deep.equal([90, 30, 90]);
                expect(settings[0].currentAction).to.equal('up');

                await endFrost(adapter, settings);
                expect(adapter.writes, 'frost ended').to.deep.equal([90, 30, 90]);
            });
        }

        it('ends completely open when the frost alarm has ended', async () => {
            const adapter = adapterMock({ light: 500 });
            const settings = shutters();

            await upLiving(adapter, settings);
            await endFrost(adapter, settings);
            await sunProtect(adapter, 30, 180, settings);
            adapter.states.temp = 5;
            await sunProtect(adapter, 30, 180, settings);

            expect(adapter.writes).to.deep.equal([90, 30, 100]);
        });

        for (const [type, overrides] of Object.entries(types)) {
            it(`stays in sun protection when a frost alarm starts and ends: ${type}`, async () => {
                const adapter = adapterMock({ position: 100, frost: false, light: 500 }, { alarmFrostLevelUpEnable: false });
                const settings = shutters(Object.assign({
                    type,
                    direction: 180,
                    directionRange: 50,
                    elevation: 8,
                    tempSensor: TEMP_ID,
                    tempInside: 20,
                    hysteresisInside: 5,
                    currentAction: 'up',
                    currentHeight: 100,
                    alarmTriggerLevel: 100,
                    alarmTriggerAction: 'up',
                }, overrides));

                await sunProtect(adapter, 30, 180, settings);
                adapter.states.frost = true;
                await shutterAlarm(adapter, 'alarmFrost', settings);
                await endFrost(adapter, settings);

                expect(adapter.writes).to.deep.equal([30]);
                expect(settings[0].currentAction).to.equal('sunProtect');
            });
        }

        it('is limited when it ends at a low sun elevation', async () => {
            const adapter = adapterMock({ position: 30 });

            await sunProtect(adapter, -0.5, 180, shutters({ currentAction: 'sunProtect', currentHeight: 30 }));

            expect(adapter.writes).to.deep.equal([90]);
        });
    });

    describe('window contact', () => {
        const window = { triggerID: WINDOW_ID, triggerChange: 'upDown', autoDrive: 'upDown' };

        it('does not open an iced shutter further when the window is opened and closed', async () => {
            const adapter = adapterMock();
            const settings = shutters(window);

            await upLiving(adapter, settings);
            adapter.states.window = true;
            await triggerChange(WINDOW_ID, adapter, settings);
            adapter.states.window = false;
            await triggerChange(WINDOW_ID, adapter, settings);

            expect(adapter.writes).to.deep.equal([90]);
            expect(settings[0].currentAction).to.equal('up');
            expect(settings[0].currentHeight).to.equal(90);
        });

        it('opens the shutter from the limited height when the frost alarm has ended', async () => {
            const adapter = adapterMock();
            const settings = shutters(window);

            await upLiving(adapter, settings);
            await endFrost(adapter, settings);
            adapter.states.window = true;
            await triggerChange(WINDOW_ID, adapter, settings);

            expect(adapter.writes).to.deep.equal([90, 100]);
        });

        it('still opens a closed shutter completely (lockout protection)', async () => {
            const adapter = adapterMock({ window: true });

            await triggerChange(WINDOW_ID, adapter, shutters(window));

            expect(adapter.writes).to.deep.equal([100]);
        });

        it('does not open an iced shutter with inverted heights further', async () => {
            const adapter = adapterMock({ position: 10, window: true }, { alarmFrostLevel: 20, alarmFrostLevelUp: 10 });

            await triggerChange(WINDOW_ID, adapter, shutters(Object.assign({
                heightUp: '0',
                heightDown: '100',
                triggerDrive: '0',
                triggerDriveTildet: '0',
                currentAction: 'up',
                currentHeight: 10,
            }, window)));

            expect(adapter.writes).to.deep.equal([]);
        });
    });

    it('keeps a shutter open that was opened completely by hand (blockManuMode)', async () => {
        const adapter = adapterMock();
        const settings = shutters();

        await upLiving(adapter, settings);
        adapter.states.position = 100;
        takeOverManualHeight(settings[0], 100, 'up', false);
        await endFrost(adapter, settings);

        expect(adapter.writes).to.deep.equal([90]);
        expect(settings[0].currentHeight).to.equal(100);
    });

    it('keeps the position to return to while another alarm drives the shutter (blockManuMode)', () => {
        for (const [currentAction, pendingAlarm] of [['rain', true], ['up', true], ['wind1', false]]) {
            const [shutter] = shutters({ currentAction, currentHeight: 100, alarmTriggerLevel: 0, alarmTriggerAction: 'down' });

            takeOverManualHeight(shutter, 100, 'up', pendingAlarm);

            expect(shutter.currentAction).to.equal('up');
            expect(shutter.alarmTriggerLevel, currentAction).to.equal(0);
            expect(shutter.alarmTriggerAction, currentAction).to.equal('down');
        }
    });

    describe('button autoAll', () => {
        it('keeps the limited height, also after the frost alarm has ended', async () => {
            const adapter = adapterMock();
            const settings = shutters();

            await upLiving(adapter, settings);
            await buttonAction(adapter, 'autoAll', settings);
            expect(settings[0].currentHeight).to.equal(90);
            expect(settings[0].currentAction).to.equal('up');

            await endFrost(adapter, settings);
            await buttonAction(adapter, 'autoAll', settings);
            expect(adapter.writes).to.deep.equal([90]);
        });

        it('opens a shutter at any other height as before', async () => {
            const adapter = adapterMock({ position: 60 });

            await buttonAction(adapter, 'autoAll', shutters({ currentAction: 'Manu_Mode', currentHeight: 60 }));

            expect(adapter.writes).to.deep.equal([100]);
        });
    });

    describe('nightly reset', () => {
        it('still counts as open the next day if the shutter stays at the limited height', async () => {
            const adapter = adapterMock({ light: 500 });
            const settings = shutters();

            await upLiving(adapter, settings);
            resetFrostUpHeight(settings[0], 90);
            settings[0].currentAction = 'none';
            await sunProtect(adapter, 30, 180, settings);

            expect(adapter.writes).to.deep.equal([90, 30]);
        });

        it('forgets the height if the shutter was moved or closed to the frost height', () => {
            const [moved] = shutters({ currentAction: 'up', frostUpHeight: 90 });
            resetFrostUpHeight(moved, 0);
            expect(moved).to.not.have.property('frostUpHeight');

            // frost height for closing is the same as the frost height up
            const [closed] = shutters({ currentAction: 'frost', frostUpHeight: 90 });
            resetFrostUpHeight(closed, 90);
            expect(closed).to.not.have.property('frostUpHeight');
        });
    });
});
