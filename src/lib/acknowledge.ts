/** Buttons below `control`, each one starts the button action of the same name */
export const CONTROL_BUTTONS = [
    'closeAll',
    'openAll',
    'closeLiving',
    'openLiving',
    'closeSleep',
    'openSleep',
    'closeChildren',
    'openChildren',
    'sunProtect',
    'sunProtectSleep',
    'sunProtectChildren',
    'sunProtectLiving',
    'autoAll',
];

/** Switches below `control`. control.Xmas is acknowledged on its own, its value is converted to a boolean. */
const CONTROL_SWITCHES = ['Holiday', 'schoolfree', 'autoLiving', 'autoSleep', 'autoChildren'];

/** Channels below `shutters` with one switch per shutter */
export const SHUTTER_SWITCH_CHANNELS = ['autoUp', 'autoDown', 'autoSun'];

/**
 * Checks if a state was written with ack=true by this instance, e.g. the acknowledgement of a command.
 *
 * Values with ack=true of others are no acknowledgement: the admin tab writes the buttons and switches with ack=true.
 *
 * @param adapter adapter instance
 * @param state state to check
 * @returns true if this instance has written the state with ack=true
 */
export function isOwnAcknowledge(adapter: ioBroker.Adapter, state: ioBroker.State): boolean {
    return state.ack === true && state.from === `system.adapter.${adapter.namespace}`;
}

/**
 * Checks if the state is a button or switch of this instance that has to be acknowledged.
 *
 * @param adapter adapter instance
 * @param id full state id
 * @returns true if a command on this state has to be acknowledged
 */
function isCommandState(adapter: ioBroker.Adapter, id: string): boolean {
    if (!id.startsWith(`${adapter.namespace}.`)) {
        return false;
    }
    const [group, name, shutter] = id.substring(adapter.namespace.length + 1).split('.');
    if (group === 'control') {
        return CONTROL_BUTTONS.includes(name) || CONTROL_SWITCHES.includes(name);
    }
    return group === 'shutters' && SHUTTER_SWITCH_CHANNELS.includes(name) && !!shutter;
}

// number of the last value handled per state id, an acknowledgement is only written for the last one
const lastHandled = new Map<string, number>();

/**
 * Registers a new value for a state. An acknowledgement of an older command that is still on its way is dropped.
 *
 * @param id full state id
 * @returns number of this value
 */
function registerValue(id: string): number {
    const count = (lastHandled.get(id) ?? 0) + 1;
    lastHandled.set(id, count);
    return count;
}

/**
 * Writes the value of a trigger data point to a switch below `control`.
 *
 * @param adapter adapter instance
 * @param name name of the switch
 * @param val value of the trigger data point
 */
export async function setControlFromTrigger(adapter: ioBroker.Adapter, name: string, val: ioBroker.StateValue): Promise<void> {
    registerValue(`${adapter.namespace}.control.${name}`);
    await adapter.setStateAsync(`control.${name}`, { val, ack: true }).catch((e) => adapter.log.warn(e));
}

/**
 * Acknowledges a command (value with ack=false) on a button or switch of this instance.
 *
 * @param adapter adapter instance
 * @param id full state id
 * @param state received state
 */
export async function acknowledgeCommand(adapter: ioBroker.Adapter, id: string, state: ioBroker.State): Promise<void> {
    if (!isCommandState(adapter, id) || isOwnAcknowledge(adapter, state)) {
        return;
    }
    const count = registerValue(id);
    if (state.ack) {
        return;
    }
    try {
        const current = await adapter.getForeignStateAsync(id);
        if (lastHandled.get(id) !== count) {
            return;
        }
        // do not overwrite a newer value of someone else, it is handled with its own event
        if (current && !isOwnAcknowledge(adapter, current) &&
            (current.ts > state.ts || (current.ts === state.ts && (current.ack || current.val !== state.val)))) {
            return;
        }
        await adapter.setForeignStateAsync(id, { val: state.val, ack: true });
    } catch (e) {
        adapter.log.warn(`Cannot acknowledge ${id}: ${e}`);
    }
}

/**
 * Acknowledges the commands that were written while the adapter was not running (or by an older version that did
 * not acknowledge them). The buttons are only acknowledged, they do not start a drive.
 *
 * @param adapter adapter instance
 * @param shutterNames names of the shutters as used in the state ids
 */
export async function acknowledgePendingCommands(adapter: ioBroker.Adapter, shutterNames: string[]): Promise<void> {
    const ids = [...CONTROL_SWITCHES, ...CONTROL_BUTTONS].map((name) => `control.${name}`);
    for (const channel of SHUTTER_SWITCH_CHANNELS) {
        ids.push(...shutterNames.map((name) => `shutters.${channel}.${name}`));
    }
    for (const id of ids) {
        const state = await adapter.getStateAsync(id).catch((e) => adapter.log.warn(e));
        if (state && !state.ack && state.val !== null) {
            await acknowledgeCommand(adapter, `${adapter.namespace}.${id}`, state);
        }
    }
}
