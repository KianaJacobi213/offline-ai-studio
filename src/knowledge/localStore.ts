import type { KnowledgeChunk } from './bm25';

export interface PrivateDocumentRecord {
  source: string;
  name: string;
  size: number;
  addedAt: string;
  chunks: KnowledgeChunk[];
}

const DB_NAME = 'offline-ai-studio-knowledge';
const DB_VERSION = 1;
const STORE_NAME = 'private_docs';

export class LocalKnowledgeStore {
  private readonly factory: IDBFactory | undefined;

  constructor(factory?: IDBFactory) {
    this.factory =
      factory ?? (typeof globalThis !== 'undefined' ? (globalThis.indexedDB as IDBFactory | undefined) : undefined);
  }

  isSupported(): boolean {
    return Boolean(this.factory);
  }

  private openDB(): Promise<IDBDatabase> {
    if (!this.factory) {
      return Promise.reject(new Error('IndexedDB is unavailable in this browser context.'));
    }
    return new Promise((resolve, reject) => {
      const req = this.factory!.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'source' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB.'));
    });
  }

  async saveDocument(record: PrivateDocumentRecord): Promise<void> {
    const db = await this.openDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({
          ...record,
          source: record.source.replace(/\\/g, '/'),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to save private document.'));
      });
    } finally {
      db.close();
    }
  }

  async listDocuments(): Promise<PrivateDocumentRecord[]> {
    const db = await this.openDB();
    try {
      return await new Promise<PrivateDocumentRecord[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as PrivateDocumentRecord[]) ?? []);
        req.onerror = () => reject(req.error ?? new Error('Failed to read private documents.'));
      });
    } finally {
      db.close();
    }
  }

  async getAllChunks(): Promise<KnowledgeChunk[]> {
    const docs = await this.listDocuments();
    return docs.flatMap((doc) => doc.chunks);
  }

  async deleteDocument(source: string): Promise<void> {
    const db = await this.openDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(source.replace(/\\/g, '/'));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to delete private document.'));
      });
    } finally {
      db.close();
    }
  }

  async clear(): Promise<void> {
    const db = await this.openDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to clear private documents.'));
      });
    } finally {
      db.close();
    }
  }
}
