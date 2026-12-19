'use strict';

const { expect } = require('chai');
const schedule = require('node-schedule');
const { shutterUpLiving } = require('../../build/lib/shutterUpLiving.js');

const SHUTTER_ID = 'shelly.0.shutter.position';
const FROST_ID = '0_userdata.0.frost';

/**
 * Builds an adapter mock with one shutter at `level` and the frost alarm state `frost`.
 *
 * @param {number} level current level of the shutter
 * @param {boolean} frost value of the frost alarm state
 * @param {number|string} levelUp configured "Alarm frost height up"
 * @returns {object} adapter mock, driven values in `writes`, debug lines in `debugs`
 */
function adapterMock(level, frost, levelUp) {
    const writes = [];
    const debugs = [];

    return {
        writes,
        debugs,
        config: {
            driveDelayUpLiving: 0,
            noGoTime: 0,
            shutterStateRound: 1,
            W_shutterUpLivingMax: '07:00',
            alarmWind1: '',
            alarmWind2: '',
            alarmRain: '',
            alarmFrost: FROST_ID,
            alarmFire: '',
            alarmFrostLevel: 80,
            alarmFrostLevelUp: levelUp,
        },
        log: { info: () => { }, debug: m => debugs.push(m), warn: () => { }, error: () => { } },
        async getStateAsync(id) {
            return id.startsWith('shutters.autoUp.') ? { val: true, ack: true } : null;
        },
        async getForeignStateAsync(id) {
            if (id === FROST_ID) {
                return { val: frost, ack: true };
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
 * @returns {object[]} one closed shutter of the living area without window contact, frost alarm enabled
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
        triggerID: '',
        triggerState: 'false',
        triggerStateTilted: 'none',
        autoDrive: 'off',
        driveAfterClose: false,
        enableAlarmFrost: true,
        currentAction: 'down',
        currentHeight: 0,
        triggerAction: 'down',
        triggerHeight: 0,
    }, overrides)];
}

/**
 * Plans the living up job, runs it and waits until the drive loop has finished.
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
        for (let i = 0; i < 100 && !adapter.debugs.some(m => m.includes('shutterUpLiving #2')); i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    } finally {
        schedule.cancelJob('shutterUpLiving');
    }
}

describe('frost alarm height up (#282)', () => {
    it('opens only up to the frost height up while the frost alarm is active', async () => {
        const adapter = adapterMock(0, true, 90);
        const settings = shutters();

        await runUpLiving(adapter, settings);

        expect(adapter.writes).to.deep.equal([90]);
        expect(settings[0].currentHeight).to.equal(90);
        expect(settings[0].currentAction).to.equal('up');
    });

    it('opens completely when the frost alarm is not active', async () => {
        const adapter = adapterMock(0, false, 90);

        await runUpLiving(adapter, shutters());

        expect(adapter.writes).to.deep.equal([100]);
    });

    it('opens completely when the frost height up is empty', async () => {
        const adapter = adapterMock(0, true, '');

        await runUpLiving(adapter, shutters());

        expect(adapter.writes).to.deep.equal([100]);
    });

    it('opens completely when the frost alarm is not enabled for the shutter', async () => {
        const adapter = adapterMock(0, true, 90);

        await runUpLiving(adapter, shutters({ enableAlarmFrost: false }));

        expect(adapter.writes).to.deep.equal([100]);
    });

    it('does not move a shutter that is already more open than the frost height up', async () => {
        const adapter = adapterMock(95, true, 90);

        await runUpLiving(adapter, shutters());

        expect(adapter.writes).to.deep.equal([]);
    });

    it('limits shutters with inverted heights (0 = open)', async () => {
        const adapter = adapterMock(100, true, 10);

        await runUpLiving(adapter, shutters({ heightUp: '0', heightDown: '100', currentHeight: 100 }));

        expect(adapter.writes).to.deep.equal([10]);
    });
});
