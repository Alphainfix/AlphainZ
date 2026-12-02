/**
 * The user's Obsidian notes, as the settings say: AlphainO's MCP server on its
 * port, while "Use Obsidian notes" is on (Settings → Advanced).
 *
 * The prefs (`obsidianVaultEnabled`, `obsidianVaultPort`, `obsidianVaultSeen`)
 * stay on this computer: an address is not one of the settings that sync.
 */
import type { ToolDispatcher } from '@beaver/agent-llm/agentLoop';
import type { ToolSchema } from '@beaver/agent-llm/types';
import { logger } from '@beaver/agent-core/platform/logger';
import { getPref, setPref } from '../../utils/prefs';
import { AlphainOClient, AlphainOError, DEFAULT_ALPHAINO_PORT, unavailableMessage, validPort, type AlphainOFailure } from './client';
import { OBSIDIAN_TOOL_PREFIX, isUsableVaultTool, obsidianTools, type ObsidianTools } from './tools';

export { AlphainOClient, AlphainOError, DEFAULT_ALPHAINO_PORT, validPort, type AlphainOFailure } from './client';

/**
 * How long a question waits for AlphainO's tool list on a computer where
 * AlphainO has never offered its tools: plenty for a server on this computer,
 * too short to notice for the many who have no AlphainO (on Windows a refused
 * connection can take a second or two). The listing goes on in the
 * background, and its outcome is kept for the next question.
 */
const FIRST_LOOK_WAIT_MS = 300;

/** Why a call on the notes cannot run while the setting is off. */
const TURNED_OFF_REASON = "Reading the user's Obsidian notes is turned off in AlphainZ's Settings → Advanced.";

/** Why a call cannot run when AlphainO answers but lists none of the tools AlphainZ uses. */
const NO_USABLE_TOOLS_REASON = 'AlphainO answers, but lists none of the tools this version of AlphainZ can use.';

/** Whether the assistant may use the Obsidian notes (on unless turned off). */
export function obsidianVaultEnabled(): boolean {
    return getPref('obsidianVaultEnabled') !== false;
}

/** AlphainO's MCP port as set, or the default. */
export function obsidianVaultPort(): number {
    return validPort(getPref('obsidianVaultPort')) ?? DEFAULT_ALPHAINO_PORT;
}

/** Whether AlphainO has ever offered a tool AlphainZ can use on this computer. */
export function obsidianVaultSeen(): boolean {
    return getPref('obsidianVaultSeen') === true;
}

function markSeen(): void {
    if (obsidianVaultSeen()) return;
    try {
        setPref('obsidianVaultSeen', true);
    } catch {
        // Only decides whether the prompt mentions the notes when they are out of reach.
    }
}

let current: { port: number; client: AlphainOClient; tools: ObsidianTools } | null = null;

/** Drops the client and ends its requests in flight. */
export function disposeObsidianTools(): void {
    current?.client.dispose();
    current = null;
}

/**
 * The vault's tools for the next question, or null while turned off. The
 * client is kept while the port stays the same, so its tool listing (and a
 * failure to get one) is reused for a while.
 */
export function obsidianToolsFromPrefs(): ObsidianTools | null {
    if (!obsidianVaultEnabled()) {
        disposeObsidianTools();
        return null;
    }
    const port = obsidianVaultPort();
    if (current?.port !== port) {
        disposeObsidianTools();
        const client = new AlphainOClient({ port });
        current = {
            port,
            client,
            tools: obsidianTools(client, { onListed: (offered) => offered > 0 && markSeen() }),
        };
    }
    return current.tools;
}

export interface ObsidianForQuestion {
    /** The `obsidian_` tools to offer; empty when there are none. */
    schemas: ToolSchema[];
    /**
     * Runs them. With none offered, a call the model makes anyway (one it saw
     * earlier in the conversation, say) fails with the reason, and AlphainO is
     * not asked.
     */
    dispatch: ToolDispatcher | null;
    /** Whether a tool name is one of them: whether it carries the prefix. */
    owns(name: string): boolean;
    /**
     * What the system prompt says about the notes:
     * - `available` when their tools are offered;
     * - `unavailable` when the setting is on and AlphainO did not answer, but
     *   it has offered its tools before on this computer, so the user does
     *   keep notes there;
     * - `off` otherwise: turned off, AlphainO answered with nothing to offer,
     *   or it has never offered a usable tool here. Most people who use AlphainZ have no
     *   AlphainO, and a prompt that mentions an Obsidian vault would have the
     *   assistant bring up one they do not have.
     */
    promptState: 'available' | 'unavailable' | 'off';
}

const ownsName = (name: string) => name.startsWith(OBSIDIAN_TOOL_PREFIX);

/** No tools to offer: a call made anyway fails with `reason`. */
function noTools(reason: string, promptState: ObsidianForQuestion['promptState']): ObsidianForQuestion {
    return {
        schemas: [],
        dispatch: async (name) => {
            logger(`obsidian: ${name} not run: ${reason}`, 3);
            throw new Error(reason);
        },
        owns: ownsName,
        promptState,
    };
}

/**
 * The notes for one question: their tools, a dispatcher, and what the prompt
 * says. Never rejects; a stop while the listing is fetched gives no tools.
 */
export async function obsidianForQuestion(signal: AbortSignal | undefined, readsImages: boolean): Promise<ObsidianForQuestion> {
    const tools = obsidianToolsFromPrefs();
    if (!tools) return noTools(TURNED_OFF_REASON, 'off');
    const seen = obsidianVaultSeen();
    const schemas = await tools.schemas(signal, seen ? {} : { waitMs: FIRST_LOOK_WAIT_MS });
    if (schemas.length > 0) {
        return { schemas, dispatch: tools.dispatcher(signal, { readsImages }), owns: tools.owns, promptState: 'available' };
    }
    const reachable = tools.reachable();
    const reason = tools.lastFailure()
        ?? (reachable === true ? NO_USABLE_TOOLS_REASON : unavailableMessage(obsidianVaultPort()));
    return noTools(reason, reachable !== true && seen ? 'unavailable' : 'off');
}

export type ObsidianConnectionCheck =
    | { ok: true; offered: number; total: number }
    | { ok: false; kind: AlphainOFailure; message: string };

/**
 * Asks AlphainO, now, which tools it offers, for the Check button: a fresh
 * client on `port`, so a port typed a moment ago is the one asked. When
 * AlphainO answers, the next question asks it again too, rather than going
 * by a failure remembered from before. Never rejects.
 */
export async function checkObsidianConnection(
    port: number = obsidianVaultPort(),
    makeClient: (port: number) => Pick<AlphainOClient, 'listTools' | 'dispose'> = (p) => new AlphainOClient({ port: p }),
): Promise<ObsidianConnectionCheck> {
    const client = makeClient(port);
    try {
        const tools = await client.listTools();
        const offered = tools.filter(isUsableVaultTool).length;
        if (offered > 0) markSeen();
        if (current?.port === port) current.tools.refresh();
        return { ok: true, offered, total: tools.length };
    } catch (error) {
        const kind = error instanceof AlphainOError ? error.kind : 'failed';
        const message = String((error as Error)?.message ?? error);
        logger(`obsidian: Check on port ${port} failed (${kind}): ${message}`, 3);
        return { ok: false, kind, message };
    } finally {
        client.dispose();
    }
}
