import React, { useCallback, useEffect, useRef, useState } from 'react';
import Button from '@beaver/agent-ui/primitives/Button';
import { SettingsGroup, SettingsRow } from './components/SettingsElements';
import { setPref } from '../../../src/utils/prefs';
import {
    checkObsidianConnection,
    DEFAULT_ALPHAINO_PORT,
    obsidianVaultEnabled,
    obsidianVaultPort,
    validPort,
    type ObsidianConnectionCheck,
} from '../../../src/services/obsidian';
import { joinSentences, t, tn } from '../../../src/utils/i18n';

type CheckState =
    | { state: 'idle' }
    | { state: 'checking' }
    | { state: 'done'; port: number; result: ObsidianConnectionCheck };

/**
 * What a check found, in a sentence. A failure the other cases do not cover
 * is described, not quoted: its reason is technical and in English, and it
 * goes to the debug output instead.
 */
function describeObsidianCheck(check: CheckState): string {
    if (check.state === 'idle') return t('Not checked yet.');
    if (check.state === 'checking') return t('Checking…');
    const { result, port } = check;
    if (result.ok) {
        return result.offered > 0
            ? tn(
                result.offered,
                'Connected: the chat can use {count} of AlphainO’s tools, which only reads.',
                'Connected: the chat can use {count} of AlphainO’s tools, all of which only read.',
            )
            : t('Connected, but none of AlphainO’s tools can be used by this version of AlphainZ.');
    }
    switch (result.kind) {
        case 'unavailable':
            return t('Not reachable: nothing answers on port {port}. Obsidian may be closed, “Enable MCP Server” may be off in AlphainO’s settings, or AlphainO may use another port.', { port: String(port) });
        case 'not-alphaino':
            return t('Another program answers on this port, not AlphainO. Check the port number.');
        case 'timeout':
            return t('Obsidian did not answer in time.');
        default:
            return t('The check did not work: the answer on port {port} was not what AlphainZ expects. Check the port, and update AlphainO and AlphainZ if either is old.', { port: String(port) });
    }
}

/**
 * Settings → Advanced → Obsidian notes: whether the chat may use the user's
 * notes through AlphainO, AlphainO's port, and a Check. On this computer only:
 * none of these settings sync.
 */
const ObsidianVaultSection: React.FC<{ check?: typeof checkObsidianConnection }> = ({ check = checkObsidianConnection }) => {
    const [enabled, setEnabled] = useState(() => obsidianVaultEnabled());
    const [portText, setPortText] = useState(() => {
        const port = obsidianVaultPort();
        return port === DEFAULT_ALPHAINO_PORT ? '' : String(port);
    });
    const [checkState, setCheckState] = useState<CheckState>({ state: 'idle' });
    const mounted = useRef(true);
    useEffect(() => () => {
        mounted.current = false;
    }, []);
    // Which check may still show its result: a change, or a newer check, retires the older ones.
    const latestCheck = useRef(0);
    const resetCheck = useCallback(() => {
        latestCheck.current += 1;
        setCheckState({ state: 'idle' });
    }, []);

    const handleToggle = useCallback(() => {
        setEnabled((was) => {
            setPref('obsidianVaultEnabled', !was);
            return !was;
        });
        resetCheck();
    }, [resetCheck]);

    const handlePort = useCallback((value: string) => {
        setPortText(value);
        setPref('obsidianVaultPort', validPort(value) ?? DEFAULT_ALPHAINO_PORT);
        resetCheck();
    }, [resetCheck]);

    const handleCheck = useCallback(async () => {
        const mine = ++latestCheck.current;
        setCheckState({ state: 'checking' });
        const port = validPort(portText) ?? DEFAULT_ALPHAINO_PORT;
        const result = await check(port);
        if (mounted.current && latestCheck.current === mine) setCheckState({ state: 'done', port, result });
    }, [check, portText]);

    const portInvalid = portText.trim() !== '' && validPort(portText) === null;

    return (
        <>
            <div className="display-flex flex-row items-center gap-2" style={{ marginTop: '20px', marginBottom: '6px', paddingLeft: '2px' }}>
                <div className="text-lg font-color-primary font-bold">{t('Obsidian Notes (AlphainO)')}</div>
            </div>
            <div className="text-base font-color-secondary mb-2" style={{ paddingLeft: '2px' }}>
                {joinSentences([
                    t('While Obsidian is open, the chat can search your notes there, read them and read their comments through AlphainO, AlphainZ’s plugin for Obsidian.'),
                    t('The chat only reads the notes, and what it reads is sent to your chat model like the rest of the conversation. Nothing is sent to Obsidian while it is closed.'),
                ])}
            </div>
            <div className="text-base font-color-secondary mb-2" style={{ paddingLeft: '2px' }}>
                {t('To connect, open Obsidian’s settings, go to AlphainO, and under “Claude (MCP)” turn on “Enable MCP Server”. That is a switch in AlphainO, not AlphainZ’s own MCP Server switch above.')}
            </div>
            <SettingsGroup>
                <SettingsRow
                    title={t('Use Obsidian notes')}
                    description={t('Offer the chat AlphainO’s tools that only read, whenever Obsidian answers')}
                    onClick={handleToggle}
                    control={
                        <input
                            type="checkbox"
                            aria-label={t('Use Obsidian notes')}
                            checked={enabled}
                            onChange={handleToggle}
                            onClick={(e) => e.stopPropagation()}
                            style={{ cursor: 'pointer', margin: 0 }}
                        />
                    }
                />
                {enabled && (
                    <>
                        <SettingsRow
                            title={t('AlphainO port')}
                            // A live region in both states, so the warning is announced when it appears.
                            description={
                                <span role="status">
                                    {portInvalid
                                        ? t('That is not a port number, so the default port, {port}, is used.', { port: String(DEFAULT_ALPHAINO_PORT) })
                                        : t('The port of AlphainO’s MCP server. Change it only if you changed it in AlphainO.')}
                                </span>
                            }
                            hasBorder
                            control={
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    value={portText}
                                    placeholder={String(DEFAULT_ALPHAINO_PORT)}
                                    onChange={(e) => handlePort(e.target.value)}
                                    className="p-1 m-0 preference-input text-sm"
                                    style={{ width: '6.5em' }}
                                    aria-label={t('AlphainO port')}
                                    aria-invalid={portInvalid}
                                />
                            }
                        />
                        <SettingsRow
                            title={t('Connection')}
                            description={<span role="status">{describeObsidianCheck(checkState)}</span>}
                            hasBorder
                            control={
                                <Button
                                    variant="outline"
                                    onClick={() => void handleCheck()}
                                    disabled={checkState.state === 'checking'}
                                    style={{ padding: '4px 6px' }}
                                    ariaLabel={t('Check the connection to AlphainO')}
                                >
                                    {t('Check')}
                                </Button>
                            }
                        />
                    </>
                )}
            </SettingsGroup>
        </>
    );
};

export default ObsidianVaultSection;
