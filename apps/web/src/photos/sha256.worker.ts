/**
 * Spec section 5 step 1: SHA-256 is computed in a Web Worker so hashing never blocks the UI
 * thread while the operator keeps shooting. Gets the photo bytes, answers with base64.
 */
interface HashRequest {
  id: number;
  buffer: ArrayBuffer;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<HashRequest>) => void) | null;
  postMessage(message: unknown): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
  const { id, buffer } = e.data;
  crypto.subtle.digest('SHA-256', buffer).then(
    (digest) => {
      scope.postMessage({ id, sha256: btoa(String.fromCharCode(...new Uint8Array(digest))) });
    },
    (err: unknown) => {
      scope.postMessage({ id, error: String(err) });
    },
  );
};
