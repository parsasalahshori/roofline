/** Settings, Connections: where the person's calendar and the ad accounts get connected. Vendor names live in this file only. */
export const connections = {
  /** The one line about connections that is still to come. */
  later: 'More connections are coming with setup.',
  /** Settings, Connections, Services: the outside services Roofline uses, and what each one needs. */
  servicesTitle: 'Services',
  servicesLoading: 'Loading your services…',
  servicesLoadFailed: 'Your services could not be loaded.',
  servicesSummary: (connected: number, total: number) => `${connected} of ${total} connected`,
  servicesIntro: 'Each service works as soon as its key is added. Keys are never typed here.',
  serviceStates: {
    connected: 'Connected',
    not_set: 'Not set up',
    incomplete: 'Missing a setting',
    refused: 'Key refused',
  } satisfies Record<'connected' | 'not_set' | 'incomplete' | 'refused', string>,
  /** Beside a service that runs on made-up data until its key is added. */
  demoNote: 'Demo',
  demoNoteLong: 'Using demo data until a key is added',
  poweredLabel: 'Powers',
  /** What to paste, and where. `file` is the keys file's name, given by the screen. */
  pasteLabel: 'Add these settings',
  pasteHere: (file: string) => `On this computer: add them to the file ${file} in the app's folder, then restart the demo.`,
  pasteWebsite: 'On the website: add them in the Render service, under its Environment tab, then redeploy.',
  stepsTitle: 'Still to do by you',
  stepDone: 'Done',
  stepNotDone: 'Not done',
  stepCheck: 'Check yourself',
  lastErrorLabel: 'Last problem',
  lastTestLabel: 'Last test',
  testOk: 'Worked',
  testFailed: 'Did not work',
  test: 'Test',
  testing: 'Testing…',
  testDisabledMissing: 'Add the required settings above before testing this connection.',
  showDetails: 'Details',
  hideDetails: 'Hide',
  connectedSummaryFallback: 'Connected and ready.',
  testBusy: 'This service was just tested. Try again in a few seconds.',
  testError: 'The test could not be run. Try again.',
  /** Said once, in words, where a time is shown ('Dec 3, 2:15 PM'). */
  atTime: (when: string) => `at ${when}`,
  /** The banners that tell the owner a missing service is why a feature is off (shared/ServiceBanner). */
  bannerLink: 'Open Connections',
  bannerRefused: (label: string, reason: string) => `${label} refused its key. ${reason}`,
  bannerRefusedPlain: (label: string) => `${label} refused its key.`,
  agentsModel: 'Agents write from templates until the Anthropic key is added.',
  agentsTexting: "Approved texts can't send until Twilio is connected.",
  frontDeskModel: "The Front Desk can't think for callers until the Anthropic key is added.",
  frontDeskTwilio: "The Front Desk can't answer calls or texts until Twilio is connected.",
  billingStripe: "Plans can't be chosen until Stripe is connected.",
  planDisabledWhy: "Not available until Stripe is connected.",
  adsGoogle: 'Google Ads is not connected on our side yet, so ad accounts cannot be linked.',
  adsMeta: 'Meta is not connected on our side yet, so ad accounts cannot be linked.',
  exactNotSet: 'EagleView is not connected yet.',
  /** The one quiet line on a map drawn without a map key. */
  basicMap: 'Basic map: no map key in this build',
  /** The names of the two ad accounts, one name each everywhere. */
  googleAds: 'Google Ads',
  meta: 'Facebook and Instagram (Meta)',
  /** The ad budget slider (Settings, Storm): its label, and the short names of its two ends beside their shares. */
  googleShareLabel: 'Share for Google Ads',
  googleShareShort: 'Google Ads',
  metaShareShort: 'Meta',
  /** What a screen reader says for the slider: it holds Google's share only, so both shares are named. */
  shareSplit: (google: number, meta: number) => `Google Ads ${google}%, Meta ${meta}%`,

  /** The words both ad account cards share. */
  stepsLabel: 'How to connect',
  /** The tag beside a card's title while nothing is linked; the linked words are `statuses`. */
  notConnected: 'Not connected',
  adConnect: 'Connect',
  checkAgain: 'Check again',
  remove: 'Remove',
  ownerOnly: 'Only the owner can connect or remove ad accounts.',
  /** The label over a linked account's ID, as each platform names it. */
  googleAccountIdLabel: 'Customer ID',
  metaAccountIdLabel: 'Ad account ID',
  /** What a person reads beside an account's status, by its status. */
  statuses: {
    pending: 'Waiting for you to accept',
    active: 'Connected',
    error: 'Needs attention',
    revoked: 'Removed',
  } satisfies Record<'pending' | 'active' | 'error' | 'revoked', string>,
  /** Google Ads: the steps and the customer ID field. */
  googleStepId: 'Type your Google Ads customer ID in the field below.',
  /** Pressing Connect is what sends the link request, so it is said in the step that says so. `managerId` is Roofline's Google manager account ID. */
  googleStepManager: (managerId: string) => `Press Connect. We send a link request from our manager account ${managerId}.`,
  googleStepManagerSoon: 'Press Connect. We send a link request from our manager account. Its ID shows here once it is set up.',
  googleStepAccept: 'In Google Ads, open Access and security, then Accept the link request.',
  googleStepCheck: 'Come back here and press Check again.',
  googleCustomerId: 'Google Ads customer ID',
  googleCustomerIdHelp: 'Ten digits, with or without dashes',
  googleIdInvalid: 'Enter the ten-digit customer ID from Google Ads.',

  /** Facebook and Instagram (Meta): the steps and the ad account ID field. */
  metaStepBusiness: (businessId: string) =>
    `In Business Settings, add our business as a partner on your ad account. Our Business ID is ${businessId}.`,
  metaStepBusinessSoon:
    'In Business Settings, add our business as a partner on your ad account. Our Business ID shows here once it is set up.',
  metaStepShare: 'Share the ad account with us.',
  metaStepId: 'Type the ad account ID in the field below.',
  metaStepConnect: 'Press Connect, then press Check again.',
  metaAdAccountId: 'Ad account ID',
  metaAdAccountIdHelp: 'Starts with act_, or is just the digits',

  /** The person's calendar (C1). */
  calendarTitle: 'Your calendar',
  providers: { google: 'Google Calendar', microsoft: 'Outlook' },
  connect: { google: 'Connect Google Calendar', microsoft: 'Connect Outlook' },
  notConfigured: 'Calendar connections aren\'t set up yet.',
  account: 'Account',
  calendarLabel: 'Calendar',
  lastSyncedLabel: 'Last synced',
  neverSynced: 'Not synced yet.',
  disconnect: 'Disconnect',
  disconnectConfirm: 'Your appointments stay in Roofline and on your calendar.',
  confirmYes: 'Disconnect',
  confirmNo: 'Keep it',
  reconnectTitle: 'Reconnect your calendar',
  loading: 'Loading your calendar…',
  loadFailed: 'Your calendar could not be loaded.',
  toasts: {
    connected: 'Calendar connected.',
    failed: 'Couldn\'t connect your calendar. Try again.',
    canceled: 'Calendar connection canceled.',
    notSetUp: 'Calendar connections aren\'t set up yet.',
  },
  chooseFailed: 'Couldn\'t change the calendar. Try again.',
  disconnectFailed: 'Couldn\'t disconnect your calendar. Try again.',
  disconnected: 'Calendar disconnected.',
  /** The short brand word for the appointment sync line ('On your Google calendar'); `providers` is the full product name. */
  providerName: { google: 'Google', microsoft: 'Outlook' },
} as const;

/** The name of a provider as the person sees it: 'google' or 'microsoft'. */
export function providerWord(provider: 'google' | 'microsoft'): string {
  return connections.providers[provider];
}

/** Why a storm ad could not start, in plain words (vendor names are allowed in this file). Mirrors apps/api/src/storm/ad-campaign.ts. */
export const adErrorCopy: Record<'policy' | 'payment' | 'access' | 'targeting' | 'other', string> = {
  policy: "Google didn't approve the ad. Edit the words and try again.",
  payment: 'The ad account has a payment problem. Fix it in Google Ads.',
  access: "Roofline can't reach this ad account anymore. Reconnect it in Settings → Connections.",
  targeting: 'The ad platform did not accept the area. Try again, or pick a smaller area.',
  other: 'The ad could not be started. Try again in a minute.',
};
