import React from 'react';

import { Box, Button, Typography } from '@mui/material';
import { SyncAlt } from '@mui/icons-material';

import { DialogConfirm, I18n } from '@iobroker/gui-components';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';

import { toStr, type ShutterEntry } from './Components/shutterDefaults';

interface BrightnessApplyState extends ConfigGenericState {
    /** The confirmation dialog is open */
    confirm: boolean;
    /** Number of shutters, which got the global values (shown until the configuration is saved) */
    applied: number | null;
}

/**
 * Button in the light sensor settings: takes over the global brightness values for closing and opening
 * into all shutters (#832). The change is stored with the save button of the instance configuration.
 */
export default class BrightnessApply extends ConfigGeneric<ConfigGenericProps, BrightnessApplyState> {
    constructor(props: ConfigGenericProps) {
        super(props);
        Object.assign(this.state, { confirm: false, applied: null });
    }

    getShutters(): ShutterEntry[] {
        const value = ConfigGeneric.getValue(this.props.data, 'events') as ShutterEntry[] | undefined;
        return Array.isArray(value) ? value : [];
    }

    /** The shutters differ from the stored configuration (the hint disappears after saving) */
    isUnsaved(): boolean {
        return (
            JSON.stringify(ConfigGeneric.getValue(this.props.originalData, 'events')) !==
            JSON.stringify(ConfigGeneric.getValue(this.props.data, 'events'))
        );
    }

    onApply(): void {
        const data = (this.props.data || {}) as Record<string, unknown>;
        const down = toStr(data.lightsensorDown);
        const up = toStr(data.lightsensorUp);
        const shutters = this.getShutters().map(s => ({ ...s, lightValueDown: down, lightValueUp: up }));
        void this.onChange('events', shutters, () => this.setState({ applied: shutters.length }));
    }

    renderConfirmDialog(): React.JSX.Element | null {
        if (!this.state.confirm) {
            return null;
        }
        const data = (this.props.data || {}) as Record<string, unknown>;
        return (
            <DialogConfirm
                title={I18n.t('Apply global values to all shutters')}
                text={I18n.t(
                    'The brightness values of all %s shutters are set to %s lux (down) and %s lux (up). Own values of the shutters are overwritten.',
                    String(this.getShutters().length),
                    toStr(data.lightsensorDown),
                    toStr(data.lightsensorUp),
                )}
                ok={I18n.t('Apply')}
                cancel={I18n.t('Cancel')}
                onClose={ok => {
                    this.setState({ confirm: false });
                    if (ok) {
                        this.onApply();
                    }
                }}
            />
        );
    }

    renderItem(_error: unknown, disabled: boolean | undefined): React.JSX.Element {
        const isDisabled = !!disabled || !this.getShutters().length;
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minHeight: 48 }}>
                <Button
                    variant="outlined"
                    color="primary"
                    disabled={isDisabled}
                    startIcon={<SyncAlt />}
                    onClick={() => this.setState({ confirm: true })}
                >
                    {I18n.t('Apply global values to all shutters')}
                </Button>
                {this.state.applied !== null && this.isUnsaved() ? (
                    <Typography
                        variant="caption"
                        sx={{ color: 'warning.main' }}
                    >
                        {I18n.t('%s shutters changed - please save the configuration', String(this.state.applied))}
                    </Typography>
                ) : null}
                {this.renderConfirmDialog()}
            </Box>
        );
    }
}
