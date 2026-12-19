/**
 * Files the user attached from their computer: a pasted screenshot, a PDF
 * dragged in from the desktop.
 *
 * They are not library items. The message names them `ext-<key>`, and the
 * reading tools open them through the executors' external-file path.
 */
import { describe, expect, it, vi } from 'vitest';

import { dataProviderToolDispatcher } from '../../../src/services/llm/zoteroToolDispatch';
import { describePromptContext } from '@beaver/agent-llm/runRequestToMessages';

const context = { toolCallId: 'call-1' };

const pastedImage = {
    type: 'external_file',
    ext_key: 'ABCD2345',
    filename: 'pasted-image-1.png',
    content_kind: 'image',
    mime_type: 'image/png',
    file_size: 2048,
};

/** Executors as the plugin registers them, answering for one pasted image and one three-page PDF. */
function provider() {
    const viewImages = vi.fn(async (request: any) => {
        if (request.external_file_key === 'ABCD2345') {
            return {
                type: 'zotero_view_images',
                external_file_key: 'ABCD2345',
                kind: 'image',
                images: [{ image_data: 'PASTED', format: 'png', width: 800, height: 600 }],
                total_pages: null,
            };
        }
        const page = request.start_page;
        if (page > 3) {
            return {
                type: 'zotero_view_images',
                kind: 'pdf',
                images: [],
                total_pages: 3,
                error: 'All requested pages are out of range (document has 3 pages)',
                error_code: 'page_out_of_range',
            };
        }
        return {
            type: 'zotero_view_images',
            kind: 'pdf',
            images: [{ image_data: `PAGE${page}`, format: 'jpeg', page_number: page, page_label: String(page) }],
            total_pages: 3,
        };
    });
    const pageImages = vi.fn(async () => ({ pages: [], total_pages: 0 }));
    const attachmentImage = vi.fn(async () => ({ image: null, error: 'not found', error_code: 'not_found' }));
    const documentRequest = vi.fn(async () => ({
        type: 'zotero_document',
        result: { document: { pageCount: 1, pages: [{ index: 0, markdown: 'Text of the attached PDF.' }] } },
    }));
    const search = vi.fn(async () => ({ pages: [] }));
    return {
        viewImages,
        pageImages,
        attachmentImage,
        documentRequest,
        search,
        map: {
            zotero_view_images_request: { handle: viewImages },
            zotero_attachment_page_images_request: { handle: pageImages },
            zotero_attachment_image_request: { handle: attachmentImage },
            zotero_document_request: { handle: documentRequest },
            zotero_attachment_search_request: { handle: search },
        },
    };
}

describe('the message', () => {
    it('names a pasted image by the id the tools open it with', () => {
        const text = describePromptContext({ attachments: [pastedImage] } as any) ?? '';
        expect(text).toContain('- pasted-image-1.png [ext-ABCD2345] — an image');
        expect(text).toContain('Call `view_attachment_image` on an attached image');
    });

    it('names a PDF from disk by its id too', () => {
        const pdf = { ...pastedImage, ext_key: 'EFGH6789', filename: 'draft.pdf', content_kind: 'pdf', mime_type: 'application/pdf' };
        expect(describePromptContext({ attachments: [pdf] } as any)).toContain('- draft.pdf [ext-EFGH6789]');
    });
});

describe('looking at a pasted image', () => {
    it('shows the model the picture', async () => {
        const { map, viewImages, attachmentImage } = provider();
        const result: any = await dataProviderToolDispatcher(map, {}, { readsImages: true })(
            'view_attachment_image', { attachment_id: 'ext-ABCD2345' }, context,
        );
        expect(result.kind).toBe('tool-images');
        expect(result.images).toEqual([{ mimeType: 'image/png', base64: 'PASTED', label: 'attached image' }]);
        expect(viewImages).toHaveBeenCalledTimes(1);
        expect(viewImages.mock.calls[0][0]).toMatchObject({
            event: 'zotero_view_images_request',
            external_file_key: 'ABCD2345',
        });
        expect(attachmentImage).not.toHaveBeenCalled();
    });

    it('is still refused to a model that reads text only', async () => {
        const { map, viewImages } = provider();
        await expect(dataProviderToolDispatcher(map, {}, { readsImages: false })(
            'view_attachment_image', { attachment_id: 'ext-ABCD2345' }, context,
        )).rejects.toThrow(/reads text only/);
        expect(viewImages).not.toHaveBeenCalled();
    });

    it('surfaces a file that is gone as a failure', async () => {
        const { map, viewImages } = provider();
        viewImages.mockResolvedValueOnce({
            type: 'zotero_view_images',
            kind: null,
            images: [],
            error: 'The attached file is no longer available.',
            error_code: 'file_missing',
        } as any);
        await expect(dataProviderToolDispatcher(map)(
            'view_attachment_image', { attachment_id: 'ext-ABCD2345' }, context,
        )).rejects.toThrow(/no longer available\. \(file_missing\)/);
    });
});

describe('a PDF attached from disk', () => {
    it('is read through the external-file path', async () => {
        const { map, documentRequest } = provider();
        const result: any = await dataProviderToolDispatcher(map)('read_document', { attachment_id: 'ext-EFGH6789' }, context);
        expect(JSON.stringify(result)).toContain('Text of the attached PDF.');
        const request = (documentRequest.mock.calls[0] as any[])[0];
        expect(request.external_file_key).toBe('EFGH6789');
        expect(request.attachment).toBeUndefined();
    });

    it('shows the pages asked for, one request each, with the page count', async () => {
        const { map, viewImages, pageImages } = provider();
        const result: any = await dataProviderToolDispatcher(map)(
            'view_page_images', { attachment_id: 'ext-EFGH6789', pages: [3, 1, 7] }, context,
        );
        expect(result.images.map((image: any) => image.base64)).toEqual(['PAGE3', 'PAGE1']);
        expect(result.text).toContain('Rendered pages 3, 1.');
        expect(result.text).toContain('Document has 3 pages total.');
        expect(viewImages.mock.calls.map((call: any[]) => [call[0].start_page, call[0].end_page]))
            .toEqual([[3, 3], [1, 1], [7, 7]]);
        expect(pageImages).not.toHaveBeenCalled();
    });

    it('cannot be searched, and the model is told to read it instead', async () => {
        const { map, search } = provider();
        await expect(dataProviderToolDispatcher(map)(
            'search_in_document', { attachment_id: 'ext-EFGH6789', query: 'phase' }, context,
        )).rejects.toThrow(/read_document/);
        expect(search).not.toHaveBeenCalled();
    });
});

describe('library ids', () => {
    it('still go to the library executors', async () => {
        const { map, viewImages, pageImages } = provider();
        await dataProviderToolDispatcher(map)('view_page_images', { attachment_id: 'u-ABCD1234', pages: [2] }, context);
        expect(pageImages).toHaveBeenCalledTimes(1);
        expect(viewImages).not.toHaveBeenCalled();
    });
});
