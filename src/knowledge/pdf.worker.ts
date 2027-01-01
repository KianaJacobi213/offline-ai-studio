/// <reference lib="webworker" />

import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { chunkText, type KnowledgeChunk } from './bm25';

// Point PDF.js to the Vite-bundled local worker (zero external CDN requests).
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfWorkerRequest {
  requestId: string;
  fileName: string;
  buffer: ArrayBuffer;
}

type PdfWorkerResponse =
  | { type: 'progress'; requestId: string; currentPage: number; totalPages: number }
  | { type: 'done'; requestId: string; chunks: KnowledgeChunk[]; pageCount: number }
  | { type: 'error'; requestId: string; message: string };

function post(msg: PdfWorkerResponse): void {
  self.postMessage(msg);
}

self.onmessage = async (event: MessageEvent<PdfWorkerRequest>) => {
  const { requestId, fileName, buffer } = event.data;
  const source = `private/${fileName.replace(/\\/g, '/')}`;

  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
    });
    const pdf = await loadingTask.promise;
    const chunks: KnowledgeChunk[] = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (text) {
        chunks.push(...chunkText(text, source, 'private', { page: pageNum }));
      }
      post({ type: 'progress', requestId, currentPage: pageNum, totalPages: pdf.numPages });
    }

    await pdf.destroy();
    post({ type: 'done', requestId, chunks, pageCount: pdf.numPages });
  } catch (err) {
    post({
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
