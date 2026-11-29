'use strict';

const { expect } = require('chai');
const schedule = require('node-schedule');
const { shutterDownLate } = require('../../build/lib/shutterDownLate.js');

const SHUTTER_ID = 'shelly.0.shutter.position';
const WINDOW_ID = 'zigbee.0.window.opened';

/**
 * Builds an adapter mock with late down at 22:15; the shutter is open (100 %).
 *
 * @param {object} [options] window (value of the window contact, undefined = no state)
 * @returns {object} adapter mock, the driven values are collected in `writes`
 */
function adapterMock(options) {
    const opts = Object.assign({ window: false }, options);
    const writes = [];

    return {
        writes,
        config: {
            LateAllDown: true,
            LateAllDownTime: '22:15',
            driveDelayUpLiving: 0,
            shutterStateRound: 1,
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFrost: '',
            alarmFire: '',
            alarmFrostLevel: 80,
        },
        log: { info: () => { }, debug: () => { }, warn: () => { }, error: () => { } },
        async getStateAsync() {
            return null;
        },
        async getForeignStateAsync(id) {
            if (id === WINDOW_ID) {
                return opts.window === undefined ? null : { val: opts.window, ack: true };
            }
            if (id === SHUTTER_ID) {
                return { val: writes.length ? writes[writes.length - 1] : 100, ack: true };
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
 * @returns {object[]} one open shutter with late down and a window contact (closed = false)
 */
function shutters(overrides) {
    return [Object.assign({
        enabled: true,
        shutterName: 'S1',
        name: SHUTTER_ID,
        LateDown: true,
        heightUp: '100',
        heightDown: '0',
        triggerID: WINDOW_ID,
        triggerState: 'false',
        triggerStateTilted: 'none',
        autoDrive: 'off',
        driveAfterClose: false,
        useOpenWindowLevel: false,
        enableAlarmFrost: false,
        currentAction: 'up',
        currentHeight: 100,
        triggerAction: 'up',
        triggerHeight: 100,
    }, overrides)];
}

/**
 * Plans the late down job and runs it once.
 *
 * @param {object} adapter adapter mock
 * @param {object[]} settings shutter settings
 */
async function runLateDown(adapter, settings) {
    await shutterDownLate(adapter, settings);
    const job = schedule.scheduledJobs.shutterDownLate;
    expect(job, 'late down job is planned').to.exist;
    try {
        await job.invoke();
    } finally {
        schedule.cancelJob('shutterDownLate');
    }
}

describe('shutterDownLate => window contact', () => {
    it('closes the shutter when the window is closed', async () => {
        const adapter = adapterMock({ window: false });
        const settings = shutters();

        await runLateDown(adapter, settings);

        expect(adapter.writes).to.deep.equal([0]);
        expect(settings[0].lastAutoAction).to.equal('Down_Late');
    });

    it('closes the shutter without a window contact', async () => {
        const adapter = adapterMock();
        const settings = shutters({ triggerID: '' });

        await runLateDown(adapter, settings);

        expect(adapter.writes).to.deep.equal([0]);
    });

    it('does not close the shutter when the door is open and the lockout protection is on', async () => {
        const adapter = adapterMock({ window: true });
        const settings = shutters();

        await runLateDown(adapter, settings);

        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].currentAction).to.equal('up');
    });

    it('remembers the drive for after the window was closed (driveAfterClose)', async () => {
        const adapter = adapterMock({ window: true });
        const settings = shutters({ driveAfterClose: true });

        await runLateDown(adapter, settings);

        expect(adapter.writes).to.deep.equal([]);
        expect(settings[0].triggerHeight).to.equal(0);
        expect(settings[0].triggerAction).to.equal('down');
    });

    it('closes the shutter with an open window when the automatic may drive down (autoDrive)', async () => {
        const adapter = adapterMock({ window: true });
        const settings = shutters({ autoDrive: 'onlyDown' });

        await runLateDown(adapter, settings);

        expect(adapter.writes).to.deep.equal([0]);
    });

    it('closes the shutter when the window is tilted and a tilted value is configured', async () => {
        const adapter = adapterMock({ window: 'tilted' });
        const settings = shutters({ triggerStateTilted: 'tilted' });

        await runLateDown(adapter, settings);

        expect(adapter.writes).to.deep.equal([0]);
    });
});
