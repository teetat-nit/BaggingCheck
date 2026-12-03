import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import Scanner from './Scanner.js';

type Callback = (result: { getText(): string } | undefined, err: unknown, ctl: Ctl) => void;
interface Ctl {
  stop: () => void;
}
const scan = vi.hoisted(() => ({ cb: null as Callback | null, stop: vi.fn() }));

vi.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: class {
    decodeFromConstraints(_c: unknown, _el: unknown, cb: Callback) {
      scan.cb = cb;
      return Promise.resolve({ stop: scan.stop });
    }
  },
}));

const decode = (text: string) => {
  act(() => {
    scan.cb?.({ getText: () => text }, undefined, { stop: scan.stop });
  });
};

describe('Scanner', () => {
  it('ignores codes that are not a Lot No., then returns the normalised Lot No.', async () => {
    const onDetected = vi.fn();
    const { unmount } = render(<Scanner onDetected={onDetected} onClose={vi.fn()} />);
    await act(() => Promise.resolve());

    decode('https://example.com/not-a-lot');
    expect(screen.getByText(/รหัสที่สแกนไม่ใช่ Lot No./)).toBeInTheDocument();
    expect(onDetected).not.toHaveBeenCalled();

    decode(' sb-2026-0200 ');
    expect(onDetected).toHaveBeenCalledWith('SB-2026-0200');
    expect(scan.stop).toHaveBeenCalled();
    decode('SB-2026-0201'); // a second code after success is ignored
    expect(onDetected).toHaveBeenCalledTimes(1);

    scan.stop.mockClear();
    unmount();
    expect(scan.stop).toHaveBeenCalled(); // camera released when the scanner closes
  });
});
