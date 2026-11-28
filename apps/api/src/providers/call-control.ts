import type { SubaccountRef } from './registrar.ts';

export interface CallControl {
  readonly configured: boolean;
  startRecording(sub: SubaccountRef, callSid: string, statusCallback?: string): Promise<{ recordingSid: string }>;
  stopRecording(sub: SubaccountRef, callSid: string, recordingSid: string): Promise<void>;
  fetchRecording(sub: SubaccountRef, recordingSid: string): Promise<Uint8Array>; // mp3
  deleteRecording(sub: SubaccountRef, recordingSid: string): Promise<void>;
  placeTestCall(i: { to: string; from: string; statusCallback: string }): Promise<{ callSid: string }>; // Roofline's own account
  /**
   * Sets the voice URL and status callback on a number of Roofline's OWN (main) account, found by its E.164 number.
   * Only the demo's DEMO_TWILIO_NUMBER uses it. Optional: an implementation without it cannot do this.
   */
  setVoiceUrlForMainNumber?(e164: string, url: string, statusCallback: string): Promise<void>;
  setVoiceUrl(sub: SubaccountRef, phoneNumberSid: string, url: string, statusCallback: string): Promise<void>;
}
