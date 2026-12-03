/** Base64 SHA-256 of a blob, as S3 expects in `x-amz-checksum-sha256`. */
export const toBase64 = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));

const digestHere = async (blob: Blob) =>
  toBase64(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));

type Pending = { resolve: (v: string) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<number, Pending>();

const getWorker = (): Worker | null => {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = new Worker(new URL('./sha256.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; sha256?: string; error?: string }>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (e.data.sha256) p?.resolve(e.data.sha256);
      else p?.reject(new Error(e.data.error ?? 'hash failed'));
    };
  }
  return worker;
};

/** Hashes in the Web Worker; falls back to the main thread where workers are unavailable. */
export const sha256Base64 = async (blob: Blob): Promise<string> => {
  const w = getWorker();
  if (!w) return digestHere(blob);
  const buffer = await blob.arrayBuffer();
  const id = nextId++;
  return new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, buffer }, [buffer]);
  });
};
