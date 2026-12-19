import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { homeownerMeasure as copy } from '../src/copy/homeownerMeasure.ts';
import { CardCapture } from '../src/features/quote/measure/CardCapture.tsx';

describe('CardCapture permission-denied recovery', () => {
  beforeEach(() => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:photo'), revokeObjectURL: vi.fn() });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows cameraBlocked warning even when retaking after a photo is already loaded', async () => {
    let state: PermissionState = 'granted';
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: vi.fn(async () => ({ state })) },
    });

    const upload = vi.fn(async () => ({ id: 'up1', widthPx: 1200, heightPx: 1600 }));
    const { container } = render(<CardCapture windowId="w1" upload={upload} maxPhotoBytes={10_000_000} onDone={() => undefined} />);

    // Upload an initial photo via library input
    const libInput = container.querySelector('input[data-card-library]') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'win.jpg', { type: 'image/jpeg' });
    fireEvent.change(libInput, { target: { files: [file] } });

    expect(await screen.findByText(copy.cardFind)).toBeInTheDocument();

    // Now camera permission is denied and user taps Retake
    state = 'denied';
    fireEvent.click(screen.getByRole('button', { name: copy.cardRetake }));

    expect(await screen.findByText(copy.cardCameraBlocked)).toBeInTheDocument();
  });
});
