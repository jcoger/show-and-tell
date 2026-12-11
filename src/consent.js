// The consent text and its version, shared by the setup page and the service worker, so
// the worker refuses to record for anyone who agreed to an older text.
export const CONSENT_TEXT = "Show & Tell will record your voice only while you're reviewing a page, turn it into text on this computer, "
  + 'then delete the recording. It never sends anything off this computer. '
  + 'Your notes and screenshots are saved to your Downloads folder.';
// Bump when CONSENT_TEXT changes in meaning: people who agreed to an older version see it once more.
export const CONSENT_VERSION = 2;

/** True when the stored consent is for the current text. */
export const consented = (consent) => !!consent && consent.version === CONSENT_VERSION;
