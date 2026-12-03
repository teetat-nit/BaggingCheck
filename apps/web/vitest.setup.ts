import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import './src/i18n.js';

afterEach(() => {
  cleanup();
});

// jsdom has no object URLs; the draft uses them for photo thumbnails.
let blobSeq = 0;
URL.createObjectURL = () => `blob:test/${++blobSeq}`;
URL.revokeObjectURL = () => undefined;
