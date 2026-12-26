// @vitest-environment jsdom

/**
 * A message that fails to render shows its text instead of taking the pane
 * down, and is rendered normally again once its content changes.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@beaver/agent-core/platform/logger', () => ({ logger: vi.fn() }));

import MarkdownErrorBoundary from '../../../react/components/messages/MarkdownErrorBoundary';

function Formatted({ content }: { content: string }) {
    if (content.includes('BREAK')) throw new Error('cannot format');
    return <p className="formatted">{content}</p>;
}

function Message({ content }: { content: string }) {
    return (
        <MarkdownErrorBoundary content={content} className="markdown">
            <Formatted content={content} />
        </MarkdownErrorBoundary>
    );
}

describe('MarkdownErrorBoundary', () => {
    let host: HTMLElement;
    let root: Root;

    beforeEach(() => {
        // React reports a caught render error on the console as well.
        vi.spyOn(console, 'error').mockImplementation(() => {});
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        vi.restoreAllMocks();
    });

    it('shows the raw text of a message that cannot be rendered', () => {
        // A JS string: a JSX attribute would decode the reference itself.
        act(() => root.render(<Message content={'a BREAK &mdash; b'} />));
        expect(host.querySelector('.formatted')).toBeNull();
        expect(host.textContent).toContain('a BREAK &mdash; b');
        expect(host.textContent).toContain('could not be formatted');
    });

    it('keeps the rest of the pane rendered', () => {
        act(() => root.render(
            <div>
                <Message content="first" />
                <Message content="second BREAK" />
                <Message content="third" />
            </div>,
        ));
        expect(Array.from(host.querySelectorAll('.formatted')).map((el) => el.textContent))
            .toEqual(['first', 'third']);
    });

    it('renders again once the content changes', () => {
        act(() => root.render(<Message content="partial BREAK" />));
        expect(host.querySelector('.formatted')).toBeNull();
        act(() => root.render(<Message content="complete answer" />));
        expect(host.querySelector('.formatted')?.textContent).toBe('complete answer');
    });
});
