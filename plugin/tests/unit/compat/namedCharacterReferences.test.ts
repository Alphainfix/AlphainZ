/**
 * Named character references in an answer, in a Zotero window.
 *
 * The markdown parser decodes `&mdash;`, `&nbsp;` and the like through
 * `decode-named-character-reference`. That package's browser build decodes by
 * assigning the reference to an element's innerHTML; Zotero's windows are
 * XHTML, where innerHTML runs the XML parser and throws on every name but the
 * five XML ones.
 * The React bundle is built for the browser, so the webpack config points the
 * package at its table-based build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import enhancedResolve from 'enhanced-resolve';

import MarkdownRenderer from '../../../react/components/messages/MarkdownRenderer';

const root = path.join(__dirname, '../../..');
const PACKAGE = 'decode-named-character-reference';

/** Resolve the package the way webpack does for the React bundle (`target: 'web'`). */
function resolveForBrowser(alias: Record<string, string>): string {
    const resolver = enhancedResolve.ResolverFactory.createResolver({
        fileSystem: new enhancedResolve.CachedInputFileSystem(fs, 4000),
        useSyncFileSystemCalls: true,
        alias,
        conditionNames: ['webpack', 'production', 'browser', 'import', 'module'],
        mainFields: ['browser', 'module', 'main'],
        extensions: ['.js'],
    });
    return resolver.resolveSync({}, root, PACKAGE) as string;
}

describe('named character references', () => {
    const savedEnv = { ...process.env };
    let alias: Record<string, string> = {};

    beforeAll(async () => {
        // The config refuses to load without these; their values do not matter here.
        process.env.BUILD_ENV = 'unit-test-without-env-file';
        for (const key of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'API_BASE_URL', 'WEBAPP_BASE_URL']) {
            process.env[key] = 'https://example.invalid';
        }
        const configModule = await import(pathToFileURL(path.join(root, 'webpack.config.js')).href);
        const config = configModule.default({}, { mode: 'production' });
        alias = config.resolve.alias;
    });

    afterAll(() => {
        process.env = savedEnv;
    });

    it('would decode through innerHTML in the browser build without the alias', () => {
        expect(resolveForBrowser({})).toMatch(/index\.dom\.js$/);
    });

    it('bundles the table-based decoder', () => {
        const resolved = resolveForBrowser(alias);
        expect(resolved).toBe(path.join(root, 'node_modules', PACKAGE, 'index.js'));
        expect(fs.readFileSync(resolved, 'utf8')).not.toContain('innerHTML');
    });

    it('renders the characters an answer names', () => {
        const html = renderToStaticMarkup(React.createElement(MarkdownRenderer, {
            content: 'A &mdash; B &rarr; C &times; D\n\n| x |\n| --- |\n| • a<br>&nbsp;&nbsp;– b |\n',
        }));
        expect(html).toContain('A — B → C × D');
        expect(html).toContain('\u00a0\u00a0– b');
    });
});
