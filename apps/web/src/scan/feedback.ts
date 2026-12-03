/** Spec section 6: vibrate and beep on a successful scan. Both are best effort. */
let audio: AudioContext | null = null;

export const confirmFeedback = (): void => {
  try {
    if ('vibrate' in navigator) navigator.vibrate(120);
  } catch {
    // not supported (iOS Safari): the beep still plays
  }
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 1000;
    gain.gain.value = 0.2;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.12);
  } catch {
    // audio blocked: vibration (where available) is the only cue
  }
};
