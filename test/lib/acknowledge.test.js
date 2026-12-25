'use strict';

const { expect } = require('chai');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const NS = 'shuttercontrol.0';
const OWN = `system.adapter.${NS}`;
const SWITCHES = ['Holiday', 'schoolfree', 'autoLiving', 'autoSleep', 'autoChildren'];
const BUTTONS = JSON.parse(readFileSync(join(__dirname, '../../io-package.json'), 'utf8'))
    .instanceObjects.filter((o) => o.common.role === 'button')
    .map((o) => o._id.replace('control.', ''));

/** Base class instead of the real adapter: a state store that emits the changes of the subscribed states */
class FakeAdapter extends EventEmitter {
    constructor() {
        super();
        this.namespace = NS;
        this.config = {
            HolidayDP: '', schoolfreeDP: '', events: [], shutterStateRound: 1, driveDelayUpLiving: 0, alarmFrost: '',
        };
        this.states = {};
        this.subscribed = [];
        this.warnings = [];
        this.started = [];
        this.running = [];
        this.clock = 1000;
        this.log = {
            info: () => { },
            debug: (msg) => this.started.push(msg),
            warn: (msg) => this.warnings.push(msg),
            error: (msg) => this.warnings.push(msg),
        };
    }

    /** Writes a state like another adapter, script or the admin and calls the state handler */
    write(id, val, ack, from = 'system.adapter.admin.0') {
        const old = this.states[id];
        const ts = ++this.clock;
        const state = { val, ack, from, ts, lc: old && old.val === val ? old.lc : ts };
        this.states[id] = state;
        this.running.push(this.onStateChange(id, { ...state }));
    }

    async settled() {
        while (this.running.length) {
            await Promise.all(this.running.splice(0));
        }
        await new Promise((resolve) => setImmediate(resolve));
        if (this.running.length) {
            await this.settled();
        }
    }

    async setForeignStateAsync(id, state) {
        this.write(id, state.val, state.ack, OWN);
    }
    async setStateAsync(id, state) {
        this.write(`${NS}.${id}`, state.val, state.ack, OWN);
    }
    async getForeignStateAsync(id) {
        return this.states[id] ? { ...this.states[id] } : null;
    }
    async getStateAsync(id) {
        return this.getForeignStateAsync(`${NS}.${id}`);
    }
    async getForeignObjectsAsync() {
        return {};
    }
    getForeignObject() { }
    async getObjectAsync() {
        return { type: 'state', common: {} };
    }
    subscribeStates(pattern) {
        this.subscribed.push(pattern);
    }
    subscribeForeignStates() { }
    async delay() { }
    setTimeout() { }
    clearTimeout() { }
}

describe('acknowledge commands (#984)', () => {
    let createAdapter;
    let adapter;

    before(() => {
        // main.js extends the class of adapter-core, which needs an installed js-controller
        const corePath = require.resolve('@iobroker/adapter-core');
        const mainPath = require.resolve('../../build/main.js');
        const original = require.cache[corePath];
        require.cache[corePath] = { id: corePath, filename: corePath, loaded: true, exports: { Adapter: FakeAdapter } };
        delete require.cache[mainPath];
        try {
            createAdapter = require(mainPath);
        } finally {
            delete require.cache[mainPath];
            if (original) {
                require.cache[corePath] = original;
            } else {
                delete require.cache[corePath];
            }
        }
    });

    beforeEach(() => {
        adapter = createAdapter({});
        adapter.calculations = 0;
        adapter.shutterDriveCalc = () => adapter.calculations++;
        adapter.createShutter = async () => { };
    });

    /** Number of started button actions */
    const actions = () => adapter.started.filter((msg) => msg === 'start buttonAction').length;
    const state = (id) => adapter.states[`${NS}.${id}`];

    for (const channel of ['autoUp', 'autoDown', 'autoSun']) {
        it(`shutters.${channel}: acknowledges the command and keeps the value`, async () => {
            for (const val of [false, true]) {
                adapter.write(`${NS}.shutters.${channel}.Kitchen`, val, false);
                await adapter.settled();
                expect(state(`shutters.${channel}.Kitchen`)).to.include({ val, ack: true, from: OWN });
            }
            expect(adapter.calculations).to.equal(0);
        });
    }

    for (const name of SWITCHES) {
        it(`control.${name}: acknowledges the command, one calculation of the times`, async () => {
            adapter.write(`${NS}.control.${name}`, true, false);
            await adapter.settled();
            expect(state(`control.${name}`)).to.include({ val: true, ack: true, from: OWN });
            expect(adapter.calculations).to.equal(1);
        });
    }

    it('knows all buttons', () => expect(BUTTONS).to.have.length(13));

    for (const name of BUTTONS) {
        it(`control.${name}: acknowledges the command and starts the action only once`, async () => {
            adapter.write(`${NS}.control.${name}`, true, false);
            await adapter.settled();
            expect(state(`control.${name}`)).to.include({ val: true, ack: true, from: OWN });
            expect(actions()).to.equal(1);
        });

        it(`control.${name}: still starts the action with ack=true of the admin tab`, async () => {
            adapter.write(`${NS}.control.${name}`, true, true);
            await adapter.settled();
            expect(actions()).to.equal(1);
            expect(state(`control.${name}`).from).to.equal('system.adapter.admin.0');
        });
    }

    it('takes over the value of a trigger data point (written with ack=true by the adapter itself)', async () => {
        adapter.config.HolidayDP = '0_userdata.0.holiday';
        for (const val of [true, false]) {
            adapter.write('0_userdata.0.holiday', val, true);
            await adapter.settled();
            expect(state('control.Holiday')).to.include({ val, ack: true });
            expect(adapter.HolidayStr).to.equal(val);
        }
        expect(adapter.calculations).to.equal(2);
    });

    it('keeps the last value when a switch is changed twice in a row', async () => {
        adapter.write(`${NS}.control.autoLiving`, true, false);
        adapter.write(`${NS}.control.autoLiving`, false, false);
        adapter.write(`${NS}.shutters.autoUp.Kitchen`, false, false);
        adapter.write(`${NS}.shutters.autoUp.Kitchen`, true, false);
        await adapter.settled();
        expect(state('control.autoLiving')).to.include({ val: false, ack: true });
        expect(adapter.autoLivingStr).to.equal(false);
        expect(state('shutters.autoUp.Kitchen')).to.include({ val: true, ack: true });
    });

    it('does not acknowledge foreign states and states of other instances', async () => {
        for (const id of ['0_userdata.0.control.openAll', 'shuttercontrol.01.control.openAll', `${NS}.shutters.autoState.Kitchen`, `${NS}.info.Azimut`]) {
            adapter.write(id, 1, false);
            await adapter.settled();
            expect(adapter.states[id].ack, id).to.equal(false);
        }
        expect(actions()).to.equal(0);
    });

    it('a failed acknowledgement is only logged', async () => {
        adapter.setForeignStateAsync = async () => {
            throw new Error('no connection');
        };
        adapter.write(`${NS}.control.openAll`, true, false);
        await adapter.settled();
        expect(actions()).to.equal(1);
        expect(adapter.warnings).to.have.length(1);
    });

    it('start: acknowledges pending commands without a drive', async () => {
        adapter.shutterSettings = [{ shutterName: 'Living room 1.5', name: 'a' }, { shutterName: '', name: 'hm.0.level' }];
        const pending = [
            'control.Holiday', 'control.openAll',
            'shutters.autoUp.Living_room_1_5', 'shutters.autoDown.Living_room_1_5', 'shutters.autoSun.hm_0_level',
        ];
        for (const id of pending) {
            adapter.states[`${NS}.${id}`] = { val: true, ack: false, from: 'system.adapter.admin.0', ts: 1, lc: 1 };
        }
        const done = { val: false, ack: true, from: 'system.adapter.admin.0', ts: 1, lc: 1 };
        adapter.states[`${NS}.control.autoLiving`] = done;
        await adapter.checkActualStates();
        await new Promise((resolve) => setTimeout(resolve, 20));
        await adapter.settled();
        for (const id of pending) {
            expect(state(id), id).to.include({ val: true, ack: true });
        }
        expect(state('control.autoLiving')).to.equal(done);
        expect(actions()).to.equal(0);
        expect(adapter.calculations).to.equal(1);
    });

    it('start: acknowledges control.Xmas switched while the adapter was stopped', async () => {
        adapter.config.XMasStart = '01.01';
        adapter.config.XMasEnd = '01.01';
        await adapter.syncXmasState();
        const inPeriod = state('info.Xmas').val;
        adapter.states[`${NS}.control.Xmas`] = { val: !inPeriod, ack: false, from: 'x', ts: 1, lc: 1 };
        await adapter.syncXmasState();
        expect(state('control.Xmas')).to.include({ val: !inPeriod, ack: true });
    });
});
