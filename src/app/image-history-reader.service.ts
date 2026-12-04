import { Injectable } from '@angular/core';
import { MobiansImage, MobiansImageMetadata } from 'src/_shared/mobians-image.interface';

/**
 * Reads pictures from this browser's image history without the history panel being on the page.
 *
 * The history panel owns the database (name, version, upgrades: see image-history-panel.component.ts).
 * This only looks: it never creates or upgrades the database, closes it as soon as it has read, and
 * answers "nothing" instead of throwing, because every caller has a fallback (the history picker,
 * or starter pictures).
 */
const READ_TIMEOUT_MS = 4000;

@Injectable({ providedIn: 'root' })
export class ImageHistoryReaderService {
  /** Separate so tests can use a database of their own. */
  databaseName = 'ImageDatabase';

  /** One image with its picture data, or null when it is not (or no longer) in this browser. */
  async image(uuid: string): Promise<MobiansImage | null> {
    if (!uuid) return null;
    const found = await this.read(async db => {
      const metadata = await request<MobiansImageMetadata | undefined>(db.transaction('ImageStore').objectStore('ImageStore').get(uuid));
      return metadata ? [metadata] : [];
    });
    return found[0] ?? null;
  }

  /** The newest images first, each with its picture data. */
  newest(limit: number): Promise<MobiansImage[]> {
    return this.read(db => new Promise((resolve, reject) => {
      const store = db.transaction('ImageStore').objectStore('ImageStore');
      if (!store.indexNames.contains('timestamp')) {
        // A database from before the timestamp index: sort what is there.
        request<MobiansImageMetadata[]>(store.getAll()).then(all => resolve(
          all.sort((a, b) => time(b) - time(a)).slice(0, limit)), reject);
        return;
      }
      const newest: MobiansImageMetadata[] = [];
      const cursorRequest = store.index('timestamp').openCursor(null, 'prev');
      cursorRequest.onerror = () => reject(cursorRequest.error);
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor || newest.length >= limit) return resolve(newest);
        newest.push(cursor.value);
        cursor.continue();
      };
    }));
  }

  /** Open, pick the wanted records, attach each one's picture, close. Anything going wrong gives []. */
  private async read(pick: (db: IDBDatabase) => Promise<MobiansImageMetadata[]>): Promise<MobiansImage[]> {
    let db: IDBDatabase | null = null;
    try {
      const work = (async () => {
        db = await this.open();
        if (!db || !db.objectStoreNames.contains('ImageStore') || !db.objectStoreNames.contains('blobStore')) return [];
        const images: MobiansImage[] = [];
        for (const metadata of await pick(db)) {
          const stored = await request<{ blob?: Blob } | undefined>(db.transaction('blobStore').objectStore('blobStore').get(metadata.UUID));
          if (stored?.blob) images.push({ ...metadata, blob: stored.blob });
        }
        return images;
      })();
      return await Promise.race([work, new Promise<MobiansImage[]>(resolve => setTimeout(() => resolve([]), READ_TIMEOUT_MS))]);
    } catch {
      return [];
    } finally {
      (db as IDBDatabase | null)?.close();
    }
  }

  /** The existing database, or null when this browser has none. Never creates or upgrades it. */
  private open(): Promise<IDBDatabase | null> {
    return new Promise(resolve => {
      let opening: IDBOpenDBRequest;
      try {
        opening = indexedDB.open(this.databaseName);
      } catch {
        return resolve(null);
      }
      // Asked for no version, so this only fires when the database does not exist yet: leave it that way.
      opening.onupgradeneeded = () => opening.transaction?.abort();
      opening.onerror = event => { event.preventDefault(); resolve(null); };
      opening.onblocked = () => resolve(null);
      opening.onsuccess = () => {
        const db = opening.result;
        // The history panel may need to upgrade while this is open: get out of its way.
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }
}

function request<T>(pending: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    pending.onsuccess = () => resolve(pending.result as T);
    pending.onerror = () => reject(pending.error);
  });
}

function time(image: MobiansImageMetadata): number {
  return image.timestamp ? new Date(image.timestamp).getTime() || 0 : 0;
}
