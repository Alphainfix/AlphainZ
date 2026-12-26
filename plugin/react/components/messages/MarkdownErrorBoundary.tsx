import React from 'react';
import { logger } from '@beaver/agent-core/platform/logger';
import { t } from '../../../src/utils/i18n';

interface MarkdownErrorBoundaryProps {
    /** The text being rendered: shown as is if rendering it fails. */
    content: string;
    className?: string;
    children: React.ReactNode;
}

interface MarkdownErrorBoundaryState {
    failed: boolean;
    /** The content that failed, once known; a different one is tried again. */
    failedContent: string | null;
}

/**
 * Keeps a message that fails to render from taking the pane down with it.
 *
 * Without a boundary, an exception while rendering one message's markdown
 * unmounts the whole React tree of the pane, conversation and composer
 * included. The failed message shows its text unformatted instead, and is
 * rendered again as soon as its content changes (a streaming answer moves on).
 */
export default class MarkdownErrorBoundary extends React.Component<
    MarkdownErrorBoundaryProps,
    MarkdownErrorBoundaryState
> {
    state: MarkdownErrorBoundaryState = { failed: false, failedContent: null };

    static getDerivedStateFromError(): Partial<MarkdownErrorBoundaryState> {
        return { failed: true };
    }

    static getDerivedStateFromProps(
        props: MarkdownErrorBoundaryProps,
        state: MarkdownErrorBoundaryState,
    ): Partial<MarkdownErrorBoundaryState> | null {
        if (state.failed && state.failedContent !== null && state.failedContent !== props.content) {
            return { failed: false, failedContent: null };
        }
        return null;
    }

    componentDidCatch(error: unknown): void {
        logger(`MarkdownErrorBoundary: rendering a message failed: ${error instanceof Error ? error.message : String(error)}`, 1);
        this.setState({ failedContent: this.props.content });
    }

    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <div className={this.props.className}>
                <div className="font-color-secondary text-sm">
                    {t('This message could not be formatted. Showing its text as is.')}
                </div>
                <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{this.props.content}</div>
            </div>
        );
    }
}
