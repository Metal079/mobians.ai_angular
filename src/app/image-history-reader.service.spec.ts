import { ImageHistoryReaderService } from './image-history-reader.service';

/** Runs against real IndexedDB, in a database of its own, shaped like the history panel's. */
describe('ImageHistoryReaderService', () => {
  const DATABASE = 'ImageDatabase-reader-spec';
  let service: ImageHistoryReaderService;

  function deleteDatabase(): Promise<void> {
    return new Promise(resolve => {
      const request = indexedDB.deleteDatabase(DATABASE);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
  }

  function databaseExists(): Promise<boolean> {
    return indexedDB.databases().then(all => all.some(database => database.name === DATABASE));
  }

  /** `images`: [id, timestamp, has picture data]. */
  function createHistory(images: Array<[string, string, boolean]>, withTimestampIndex = true, version = 38): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open(DATABASE, version);
      opening.onupgradeneeded = () => {
        const db = opening.result;
        const store = db.createObjectStore('ImageStore', { keyPath: 'UUID' });
        if (withTimestampIndex) store.createIndex('timestamp', 'timestamp', { unique: false });
        db.createObjectStore('blobStore', { keyPath: 'UUID' });
      };
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result;
        const tx = db.transaction(['ImageStore', 'blobStore'], 'readwrite');
        for (const [UUID, timestamp, hasBlob] of images) {
          tx.objectStore('ImageStore').put({ UUID, timestamp: new Date(timestamp), prompt: `prompt ${UUID}`, width: 1024, height: 1024, aspectRatio: 'square' });
          if (hasBlob) tx.objectStore('blobStore').put({ UUID, blob: new Blob([UUID], { type: 'image/webp' }) });
        }
        tx.oncomplete = () => resolve(db);
        tx.onerror = () => reject(tx.error);
      };
    });
  }

  beforeEach(async () => {
    await deleteDatabase();
    service = new ImageHistoryReaderService();
    service.databaseName = DATABASE;
  });

  afterEach(deleteDatabase);

  it('finds nothing, and creates nothing, in a browser with no image history', async () => {
    expect(await service.image('anything')).toBeNull();
    expect(await service.newest(4)).toEqual([]);
    expect(await databaseExists()).toBeFalse();
  });

  it('reads one image with its picture data', async () => {
    (await createHistory([['a', '2026-12-01T10:00:00Z', true], ['b', '2026-12-02T10:00:00Z', true]])).close();
    const image = await service.image('b');
    expect(image).toEqual(jasmine.objectContaining({ UUID: 'b', prompt: 'prompt b', width: 1024 }));
    expect(await image!.blob!.text()).toBe('b');
    expect(await service.image('missing')).toBeNull();
    expect(await service.image('')).toBeNull();
  });

  it('lists the newest images first, skipping any whose picture data is gone', async () => {
    (await createHistory([
      ['old', '2026-11-01T10:00:00Z', true], ['newest', '2026-12-03T10:00:00Z', true],
      ['no-data', '2026-12-02T12:00:00Z', false], ['middle', '2026-12-02T10:00:00Z', true],
    ])).close();
    expect((await service.newest(3)).map(image => image.UUID)).toEqual(['newest', 'middle']);
    expect((await service.newest(10)).map(image => image.UUID)).toEqual(['newest', 'middle', 'old']);
    expect(await service.image('no-data')).toBeNull();
  });

  it('still sorts by time in a database from before the timestamp index', async () => {
    (await createHistory([['a', '2026-12-01T10:00:00Z', true], ['b', '2026-12-03T10:00:00Z', true], ['c', '2026-12-02T10:00:00Z', true]], false)).close();
    expect((await service.newest(2)).map(image => image.UUID)).toEqual(['b', 'c']);
  });

  it('leaves the database free for the history panel: it reads beside an open connection and lets an upgrade through', async () => {
    const panel = await createHistory([['a', '2026-12-01T10:00:00Z', true]]);
    expect((await service.newest(1)).map(image => image.UUID)).toEqual(['a']);   // the panel's connection is open
    panel.close();
    // If the reader had kept its connection open, this upgrade would be blocked.
    const upgraded = await new Promise<string>(resolve => {
      const opening = indexedDB.open(DATABASE, 39);
      opening.onblocked = () => resolve('blocked');
      opening.onupgradeneeded = () => {};
      opening.onsuccess = () => { opening.result.close(); resolve('upgraded'); };
      opening.onerror = () => resolve('error');
    });
    expect(upgraded).toBe('upgraded');
  });

  it('answers nothing instead of throwing when the database is not the history it expects', async () => {
    await new Promise<void>((resolve, reject) => {
      const opening = indexedDB.open(DATABASE, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore('SomethingElse');
      opening.onsuccess = () => { opening.result.close(); resolve(); };
      opening.onerror = () => reject(opening.error);
    });
    expect(await service.newest(4)).toEqual([]);
    expect(await service.image('a')).toBeNull();
    spyOn(indexedDB, 'open').and.throwError('blocked by the browser');
    expect(await service.newest(4)).toEqual([]);
  });
});
