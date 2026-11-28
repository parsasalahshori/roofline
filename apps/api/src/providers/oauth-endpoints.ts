/**
 * The OAuth token endpoints, in a module that imports nothing. The calendar providers and the connections check
 * (calendar/oauth-probe.ts, read by connections/catalog.ts) both need them; keeping them here stops the import cycle
 * providers/calendar.ts -> connections/mode.ts -> catalog.ts -> oauth-probe.ts -> the providers -> providers/calendar.ts,
 * which left a constant uninitialised when a program loaded those modules in that order.
 */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
