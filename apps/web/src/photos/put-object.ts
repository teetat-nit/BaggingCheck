/**
 * PUT of the photo bytes straight to S3 (spec section 5 step 3: bytes never pass through the
 * API). XMLHttpRequest rather than fetch, because only XHR reports upload progress.
 */
export class UploadHttpError extends Error {
  constructor(readonly status: number) {
    super(`upload failed: HTTP ${status}`);
    this.name = 'UploadHttpError';
  }
}

export class UploadNetworkError extends Error {
  constructor() {
    super('upload failed: network error');
    this.name = 'UploadNetworkError';
  }
}

export const putObject = (
  url: string,
  headers: Record<string, string>,
  body: Blob,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    // Exactly the signed headers (content-type, checksum, KMS): they are part of the signature.
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve();
      } else reject(new UploadHttpError(xhr.status));
    };
    xhr.onerror = () => {
      reject(new UploadNetworkError());
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => {
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener(
      'abort',
      () => {
        xhr.abort();
      },
      { once: true },
    );
    xhr.send(body);
  });
