/**
 * OS-native system notifications for events the user may miss while working
 * outside the Beaver UI.
 *
 * Five events are surfaced:
 *   - Deferred approval requests (note edit, metadata change, cost
 *     confirmation, ...): the approval UI only renders inside the Beaver
 *     sidebar, so if the user is elsewhere the task stalls waiting for a
 *     decision (see notifyApprovalRequest).
 *   - User questions (ask_user_question tool): the question panel only renders
 *     inside the sidebar, so the run stalls until the user answers and a user
 *     working elsewhere has no signal it is waiting (see notifyUserQuestion).
 *   - Credit confirmations: the run pauses on a spending decision that can only
 *     be answered in the sidebar (see notifyCreditConfirmation).
 *   - Batch approvals: the run pauses before a batch starts changing the
 *     library, and the card only renders in the sidebar (see
 *     notifyBatchApproval).
 *   - Completed responses: the reply only renders inside the sidebar, so a
 *     user working elsewhere has no signal it is ready (see notifyRunComplete).
 *
 * All are gated on whether the user can currently see the Beaver UI. Three
 * visibility scenarios are handled (see getBeaverVisibility):
 *   A) Beaver UI is on screen and focused  -> no notification (user sees it).
 *   B) A Zotero window is focused but Beaver is not visible -> system
 *      notification for now. This is the intended seam for a future in-app
 *      Zotero notification; replace the SCENARIO_B branch when that exists.
 *   C) Zotero is in the background -> system notification (only way to reach
 *      the user).
 *
 * Clicking a notification focuses the Zotero/Beaver window and opens the
 * Beaver sidebar so the user lands directly on the pending approval or reply.
 */

import { config } from "../../package.json";
import { logger } from "@beaver/agent-core/platform/logger";
import { getPref } from "../utils/prefs";
import { t } from "../utils/i18n";
import { store } from "../../react/store";
import { isSidebarVisibleAtom } from "../../react/atoms/ui";
import { BeaverUIFactory } from "../ui/ui";
import {
    WSAskUserQuestionRequest,
    WSBatchApprovalRequest,
    WSCreditConfirmationRequest,
    WSDeferredApprovalRequest,
} from "@beaver/agent-core/protocol/agentProtocol";

type BeaverVisibility = "alphainz-visible" | "zotero-focused" | "zotero-unfocused";

const NOTIFICATION_ICON = `chrome://${config.addonRef}/content/icons/alphain.png`;

// Stable alert names: a new notification with the same name replaces the
// previous one instead of stacking, so parallel approvals (or back-to-back
// responses) never pile up. Separate names keep approval and response-ready
// notifications from replacing each other.
const APPROVAL_NOTIFICATION_NAME = "alphainz-approval";
const QUESTION_NOTIFICATION_NAME = "alphainz-question";
const CREDIT_CONFIRMATION_NOTIFICATION_NAME = "alphainz-credit-confirmation";
const BATCH_APPROVAL_NOTIFICATION_NAME = "alphainz-batch-approval";
const RUN_COMPLETE_NOTIFICATION_NAME = "alphainz-run-complete";

// Notification bodies are one-liners in the OS shell; longer copy is elided
// rather than wrapped. The card in the sidebar carries the full text.
const MAX_BODY_CHARS = 160;

// Parallel tool calls can queue several approvals in the same tick. Collect
// them for a short window and surface a single notification with a count.
const COALESCE_WINDOW_MS = 400;

let queuedApprovals: WSDeferredApprovalRequest[] = [];
let coalesceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Determine whether the user can currently see the Beaver UI.
 */
function getBeaverVisibility(): BeaverVisibility {
    let mainWindowFocused = false;
    try {
        const mainWindow = Zotero.getMainWindow();
        mainWindowFocused = mainWindow?.document?.hasFocus?.() === true;
    } catch {
        // Ignore — treat as not focused
    }

    let beaverWindowFocused = false;
    try {
        const beaverWindow = BeaverUIFactory.findBeaverWindow();
        beaverWindowFocused = beaverWindow != null && !beaverWindow.closed &&
            beaverWindow.document?.hasFocus?.() === true;
    } catch {
        // Ignore — treat as not focused
    }

    const sidebarVisible = store.get(isSidebarVisibleAtom) === true;

    // Scenario A: the approval UI is in front of the user.
    if (beaverWindowFocused || (mainWindowFocused && sidebarVisible)) {
        return "alphainz-visible";
    }

    // Scenario B: a Zotero window is focused, but Beaver is not visible.
    if (mainWindowFocused) {
        return "zotero-focused";
    }

    // Scenario C: Zotero is in the background.
    return "zotero-unfocused";
}

/**
 * Whether an event that stalls waiting for the user should surface an
 * OS-native notification: the user opted in, and the Beaver UI is not already
 * in front of them.
 */
function shouldNotifySystem(): boolean {
    if (getPref("enableSystemNotifications") !== true) {
        return false;
    }

    switch (getBeaverVisibility()) {
        case "alphainz-visible":
            // Scenario A: the pending UI is already on screen — nothing to do.
            return false;
        case "zotero-focused":
            // SCENARIO B: Zotero is focused but Beaver is not visible.
            // TODO: when an in-app Zotero notification exists, route this case
            // there instead of falling through to a system notification.
            return true;
        case "zotero-unfocused":
            // Scenario C: Zotero is in the background.
            return true;
    }
}

/**
 * Human-readable notification text for an approval request.
 */
function describeApproval(event: WSDeferredApprovalRequest): { title: string; body: string } {
    const title = t("AlphainZ needs your approval");
    switch (event.action_type) {
        case "confirm_extraction":
            return { title, body: t("Approve text extraction to let the task continue.") };
        case "confirm_external_search":
            return { title, body: t("Approve an external literature search to let the task continue.") };
        case "edit_note":
        case "edit_note_batch":
            return { title, body: t("Review a note edit to let the task continue.") };
        case "edit_annotations":
            return { title, body: t("Review an annotation change to let the task continue.") };
        case "edit_metadata":
            return { title, body: t("Review a metadata change to let the task continue.") };
        default:
            return { title, body: t("A task is waiting for your decision.") };
    }
}

/**
 * Notification text for one or more queued approval requests. A single request
 * gets a specific message; a burst collapses into a count.
 */
function describeApprovals(events: WSDeferredApprovalRequest[]): { title: string; body: string } {
    if (events.length === 1) {
        return describeApproval(events[0]);
    }
    return {
        title: t("AlphainZ needs your approval"),
        body: t("{count} actions are waiting for your decision.", { count: events.length }),
    };
}

/**
 * How often to look for the notification server's pipe while one of our
 * notifications can still be clicked (Windows only).
 */
const CLICK_PIPE_POLL_MS = 250;

/** Ends the click watch of each notification name that is still up. */
const clickWatches = new Map<string, () => void>();

/**
 * Let a click on a Windows notification reach Zotero at once, with the right to
 * come to the front.
 *
 * Windows hands a click on a notification to the engine's notification server,
 * the one program then allowed to bring another to the front. The server starts
 * the browser the engine was built for so that it can claim the click, and
 * Zotero has no such program, so the server waits ten seconds on a pipe named
 * after the notification for a claim that never comes. Only then does Zotero
 * hear of the click, without the right to come to the front. So while the
 * notification is up, Zotero looks for that pipe itself and answers it through
 * the engine's own `handleWindowsTag`, as the browser would: the server hands
 * Zotero the right, and the click arrives at once.
 *
 * Returns the function that ends the watch, or nothing when there is nothing
 * to watch.
 */
function watchForClickOnWindows(name: string, windowsTag: string): (() => void) | undefined {
    clickWatches.get(name)?.();
    if (!windowsTag) return undefined;

    const ChromeUtils = (globalThis as any).ChromeUtils;
    const { ctypes } = ChromeUtils.importESModule('resource://gre/modules/ctypes.sys.mjs');
    const { AppConstants } = ChromeUtils.importESModule('resource://gre/modules/AppConstants.sys.mjs');
    const windowsAlerts = (Components.classes as any)["@mozilla.org/system-alerts-service;1"]
        .getService((Components.interfaces as any).nsIWindowsAlertsService);
    const kernel32 = ctypes.open('kernel32.dll');
    const WaitNamedPipeW = kernel32.declare(
        'WaitNamedPipeW', ctypes.winapi_abi, ctypes.int32_t, ctypes.char16_t.ptr, ctypes.uint32_t,
    );
    const pipe = `\\\\.\\pipe\\${AppConstants.MOZ_APP_NAME}${windowsTag}`;

    let stopped = false;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        kernel32.close();
        if (clickWatches.get(name) === stop) clickWatches.delete(name);
    };
    const timer = setInterval(() => {
        // A disabled or updated plugin leaves its timers running in the window;
        // shutdown drops this copy's store, so the watch ends itself then.
        if (Zotero.__alphainzJotaiStore !== store) {
            stop();
            return;
        }
        // Waiting a millisecond only asks whether the pipe exists; opening it
        // would use up the server's one connection.
        if (WaitNamedPipeW(pipe, 1) === 0) return;
        stop();
        windowsAlerts.handleWindowsTag(windowsTag).catch((error: unknown) => {
            logger(`systemNotifications: Could not claim the notification click: ${error}`, 1);
        });
    }, CLICK_PIPE_POLL_MS);
    clickWatches.set(name, stop);
    return stop;
}

/**
 * Focus the Beaver UI: raise the separate window if open, otherwise focus the
 * main Zotero window and open the sidebar.
 */
function focusBeaver(): void {
    try {
        const beaverWindow = BeaverUIFactory.findBeaverWindow();
        if (beaverWindow && !beaverWindow.closed) {
            beaverWindow.focus();
            return;
        }

        const mainWindow = Zotero.getMainWindow();
        if (!mainWindow) return;
        mainWindow.focus();

        const eventBus = (mainWindow as any).__alphainzEventBus;
        if (eventBus) {
            eventBus.dispatchEvent(
                new (mainWindow as any).CustomEvent("toggleChat", {
                    detail: { forceOpen: true },
                }),
            );
        }
    } catch (error) {
        logger(`systemNotifications: Failed to focus Beaver: ${error}`, 1);
    }
}

/**
 * Show an OS-native notification that focuses Beaver when clicked. `name`
 * groups replaceable notifications: a later notification with the same name
 * replaces the earlier one instead of stacking.
 */
function showNotification(title: string, body: string, name: string): void {
    try {
        const alertsService = (Components.classes as any)["@mozilla.org/alerts-service;1"]
            .getService(Components.interfaces.nsIAlertsService);
        const alert = (Components.classes as any)["@mozilla.org/alert-notification;1"]
            .createInstance((Components.interfaces as any).nsIAlertNotification);
        alert.init(
            name, // shared name so notifications replace, never stack
            NOTIFICATION_ICON,
            title,
            body,
            true, // text clickable
            "", // cookie (unused — the click handler always focuses Beaver)
        );

        let ended = false;
        let endClickWatch: (() => void) | undefined;
        const listener = {
            observe(_subject: unknown, topic: string) {
                if (topic === "alertclickcallback" || topic === "alertfinished") {
                    ended = true;
                    endClickWatch?.();
                }
                if (topic === "alertclickcallback") {
                    focusBeaver();
                    // Dismiss the notification so it does not linger (e.g. in the
                    // macOS Notification Center) after the user has acted on it.
                    try {
                        alertsService.closeAlert(name);
                    } catch {
                        // Best-effort: the OS usually clears the clicked alert itself.
                    }
                }
            },
        };

        alertsService.showAlert(alert, listener);
        if (Zotero.isWin && !ended) {
            try {
                endClickWatch = watchForClickOnWindows(name, String(alert.id ?? ""));
            } catch (error) {
                logger(`systemNotifications: Clicks will reach Zotero late: ${error}`, 2);
            }
        }
    } catch (error) {
        // System notifications are best-effort; the in-sidebar UI remains the
        // source of truth.
        logger(`systemNotifications: Failed to show notification: ${error}`, 1);
    }
}

/**
 * Show an OS-native notification for one or more pending approval requests.
 */
function showSystemNotification(events: WSDeferredApprovalRequest[]): void {
    if (events.length === 0) return;
    const { title, body } = describeApprovals(events);
    showNotification(title, body, APPROVAL_NOTIFICATION_NAME);
}

/**
 * Surface the approvals collected during the coalescing window as one
 * notification, then reset for the next batch.
 */
function flushQueuedApprovals(): void {
    coalesceTimer = null;
    const events = queuedApprovals;
    queuedApprovals = [];
    showSystemNotification(events);
}

/**
 * Decide whether to surface a system notification for a pending approval
 * request, based on whether the user can currently see the Beaver UI.
 */
export function notifyApprovalRequest(event: WSDeferredApprovalRequest): void {
    if (!shouldNotifySystem()) {
        return;
    }

    // Coalesce a burst of parallel approvals into a single notification. The
    // window opens on the first queued request and flushes everything together.
    queuedApprovals.push(event);
    if (coalesceTimer === null) {
        coalesceTimer = setTimeout(flushQueuedApprovals, COALESCE_WINDOW_MS);
    }
}

/**
 * Notification text for a pending user question. A single question shows its
 * text directly; a burst of questions collapses into a count.
 */
function describeQuestions(event: WSAskUserQuestionRequest): { title: string; body: string } {
    const title = t("AlphainZ has a question");
    const questions = event.questions ?? [];
    if (questions.length <= 1) {
        const question = questions[0]?.question?.trim();
        return {
            title,
            body: question && question.length > 0
                ? question
                : t("Answer a question to let the task continue."),
        };
    }
    return {
        title,
        body: t("{count} questions are waiting for your answer.", { count: questions.length }),
    };
}

/**
 * Surface a system notification when the agent asks the user a question
 * and the user can't currently see the Beaver UI.
 */
export function notifyUserQuestion(event: WSAskUserQuestionRequest): void {
    if (!shouldNotifySystem()) {
        return;
    }

    const { title, body } = describeQuestions(event);
    showNotification(title, body, QUESTION_NOTIFICATION_NAME);
}

/** Shorten a body to one notification-sized line. */
function truncateBody(text: string): string {
    const cleaned = text.replace(/\s+/g, " ").trim();
    return cleaned.length > MAX_BODY_CHARS
        ? `${cleaned.slice(0, MAX_BODY_CHARS - 1).trimEnd()}…`
        : cleaned;
}

/**
 * Surface a system notification when a run pauses for a credit confirmation
 * and the user can't currently see the Beaver UI.
 *
 * The title and body are the backend's own copy — this path composes no
 * wording of its own, exactly as the card does.
 */
export function notifyCreditConfirmation(event: WSCreditConfirmationRequest): void {
    if (!shouldNotifySystem()) {
        return;
    }

    // Keep notification copy consistent with the backend-provided card text.
    showNotification(
        event.title,
        truncateBody(event.message),
        CREDIT_CONFIRMATION_NOTIFICATION_NAME,
    );
}

/**
 * Surface a system notification when a run pauses for a batch approval and the
 * user can't currently see the Beaver UI.
 *
 * The title and body are the backend's own copy — this path composes no
 * wording of its own, exactly as the card does.
 *
 * The body is the batch goal. The destructive warning stays on the card: it is
 * a separate claim about what will be removed, it only reads as one in its own
 * block, and appending it here would both invent a combined sentence and risk
 * eliding a destruction claim mid-word at the one-line limit.
 */
export function notifyBatchApproval(event: WSBatchApprovalRequest): void {
    if (!shouldNotifySystem()) {
        return;
    }

    showNotification(
        event.title,
        truncateBody(event.message),
        BATCH_APPROVAL_NOTIFICATION_NAME,
    );
}

/**
 * The run already notified for, so two completion signals cannot both fire.
 *
 * A run running against a server ends with `run_complete` and then `done`; a
 * run orchestrated locally only ever reaches `done`. The notification hung off
 * `run_complete` alone, so it never fired locally at all — the user reported
 * simply never seeing one. Both call this now, and the run id keeps the server
 * path from notifying twice.
 */
let lastNotifiedRunId: string | null = null;

/**
 * Surface a system notification when a response finishes and the user can't
 * currently see the Beaver UI (working in another app, or Zotero focused but
 * the sidebar hidden). Clicking opens Beaver on the completed response.
 *
 * `runId` is optional so a caller without one still notifies; only a repeat of
 * the *same* id is suppressed.
 */
export function notifyRunComplete(runId?: string | null): void {
    if (getPref("enableResponseCompleteNotifications") !== true) {
        return;
    }

    if (runId && runId === lastNotifiedRunId) {
        return;
    }
    if (runId) lastNotifiedRunId = runId;

    // Scenario A: the response is already on screen — nothing to do. Scenarios
    // B and C (Beaver hidden, or Zotero in the background) both get notified.
    if (getBeaverVisibility() === "alphainz-visible") {
        return;
    }

    showNotification(
        t("AlphainZ finished"),
        t("Your response is ready. Click to open it."),
        RUN_COMPLETE_NOTIFICATION_NAME,
    );
}

/** Test seam: forget which run was last notified. */
export function resetRunCompleteNotificationState(): void {
    lastNotifiedRunId = null;
}
