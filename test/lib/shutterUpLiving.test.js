'use strict';

const { expect } = require('chai');
const schedule = require('node-schedule');
const { shutterUpLiving } = require('../../build/lib/shutterUpLiving.js');

const SHUTTER_ID = 'shelly.0.shutter.position';
const WINDOW_ID = 'zigbee.0.window.opened';

/**
 * Builds an adapter mock; the shutter is at `level`, the window is open.
 *
 * @param {number} level current level of the shutter
 * @returns {object} adapter mock, log lines in `infos`, driven values in `writes`
 */
function adapterMock(level) {
    const infos = [];
    const writes = [];

    return {
        infos,
        writes,
        config: {
            driveDelayUpLiving: 0,
            noGoTime: 0,
            shutterStateRound: 1,
            W_shutterUpLivingMax: '07:00',
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFrost: '',
            alarmFire: '',
        },
        log: { info: m => infos.push(m), debug: () => { }, warn: () => { }, error: () => { } },
        async getStateAsync(id) {
            return id.startsWith('shutters.autoUp.') ? { val: true, ack: true } : null;
        },
        async getForeignStateAsync(id) {
            if (id === WINDOW_ID) {
                return { val: true, ack: true };
            }
            if (id === SHUTTER_ID) {
                return { val: level, ack: true, lc: 0 };
            }
            return null;
        },
        async setForeignStateAsync(id, val) {
            writes.push(val);
        },
        async setStateAsync() { },
        delay: () => Promise.resolve(),
    };
}

/**
 * @param {object} [overrides] properties to overwrite
 * @returns {object[]} one closed shutter of the living area with an open window and "drive after close"
 */
function shutters(overrides) {
    return [Object.assign({
        enabled: true,
        shutterName: 'S1',
        name: SHUTTER_ID,
        typeUp: 'living',
        heightUp: '100',
        heightDown: '0',
        heightDownSun: '30',
        triggerID: WINDOW_ID,
        triggerState: 'false',
        triggerStateTilted: 'none',
        autoDrive: 'off',
        driveAfterClose: true,
        currentAction: 'down',
        currentHeight: 0,
        triggerAction: 'down',
        triggerHeight: 0,
    }, overrides)];
}

/**
 * Plans the living up job, runs it and waits until the drive loop has logged its result.
 *
 * @param {object} adapter adapter mock
 * @param {object[]} settings shutter settings
 */
async function runUpLiving(adapter, settings) {
    await shutterUpLiving(adapter, '07:00', false, settings);
    const job = schedule.scheduledJobs.shutterUpLiving;
    expect(job, 'living up job is planned').to.exist;
    try {
        job.invoke();
        for (let i = 0; i < 50 && !adapter.infos.some(m => m.includes('Will open')); i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    } finally {
        schedule.cancelJob('shutterUpLiving');
    }
}

describe('shutterUpLiving => drive after the window was closed', () => {
    it('remembers the up drive when the shutter is closed (#15)', async () => {
        const adapter = adapterMock(0);
        const settings = shutters();

        await runUpLiving(adapter, settings);

        expect(adapter.writes).to.deep.equal([]);
        expect(adapter.infos.some(m => m.includes('#15 Will open'))).to.equal(true);
        expect(settings[0].triggerHeight).to.equal(100);
        expect(settings[0].triggerAction).to.equal('up');
    });

    it('recognises a shutter that is already at the up level (#16)', async () => {
        const adapter = adapterMock(100);
        const settings = shutters({ currentAction: 'up', currentHeight: 100 });

        await runUpLiving(adapter, settings);

        expect(adapter.writes).to.deep.equal([]);
        // before, the level was compared with a property that does not exist, so always "#15" was logged
        expect(adapter.infos.some(m => m.includes('#16 Will open'))).to.equal(true);
        expect(adapter.infos.some(m => m.includes('#15 Will open'))).to.equal(false);
    });
});
