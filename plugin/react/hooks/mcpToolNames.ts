/**
 * The assistant's tool names, as MCP serves them.
 *
 * Shared by the MCP server's two sets of tools: the assistant's library tools
 * (`mcpLibraryTools`) and the older ones (`useMcpServer`).
 */

/*
 * The assistant's names for the tools MCP serves under other names.
 *
 * The assistant's tool descriptions point at its tools by name ("then
 * read_document those pages"). An MCP client has no tool by those names, so in
 * the descriptions each one becomes the MCP tool that does the same job. Both
 * number pages from 1, counted from the first page of the file. In a result,
 * only the assistant's own messages are rewritten (`withMcpNamesInMessages`),
 * and in a failure its message (`withMcpToolNamesInMessage`): the rest is the
 * library's own text, which may contain these words.
 */
const MCP_NAME_FOR: Readonly<Record<string, string>> = {
    item_search_by_topic: 'search_by_topic',
    item_search_by_metadata: 'search_by_metadata',
    get_metadata: 'get_item_details',
    read_document: 'read_attachment',
};

const ASSISTANT_TOOL_NAME = /\b(?:item_search_by_topic|item_search_by_metadata|get_metadata|read_document)\b/g;

/** Rewrite the assistant's tool names in a tool description to the MCP tools that do the same job. */
export function withMcpToolNames(text: string): string {
    return text.replace(ASSISTANT_TOOL_NAME, (name) => MCP_NAME_FOR[name] ?? name);
}

/**
 * `withMcpToolNames` for one of the assistant's own messages, outside its
 * double quotes: a quoted part is what was asked for (a query, an id), which
 * may happen to be one of these words.
 */
export function withMcpToolNamesInMessage(text: string): string {
    return text.split(/("[^"]*")/).map((part, index) => (index % 2 === 1 ? part : withMcpToolNames(part))).join('');
}

/**
 * A result with the assistant's tool names in its own messages rewritten to
 * the MCP tools that do the same job: the `note`, `search_note` and `error` a
 * result carries ("call read_document again with pages"). The library's text
 * is left as it is.
 */
export function withMcpNamesInMessages(value: unknown): unknown {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const key of ['note', 'search_note', 'error']) {
        if (typeof out[key] === 'string') out[key] = withMcpToolNamesInMessage(out[key] as string);
    }
    return out;
}
