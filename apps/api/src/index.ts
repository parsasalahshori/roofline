export { type AppDeps, type AppOptions, createApp } from './app.ts';
export { type GoogleClaims, GoogleUnavailableError, type GoogleVerifier, JoseGoogleVerifier } from './auth/google.ts';
export { type Clock, systemClock } from './clock.ts';
export { type Config, ConfigError, loadConfig } from './config.ts';
export { buildDeps, loadConfigOrExit } from './deps.ts';
// Key-ready: the demo's .env.keys reader and the connections registry (connections/)
export { type DemoKeys, demoKeys, parseEnvKeys, stripProviderEnv } from './connections/env-keys.ts';
export { serviceMode } from './connections/mode.ts';
export { describeConnections, formatConnectionsTable, reportServiceError, reportServiceOk, testConnection } from './connections/registry.ts';
export { AppError, describeErrorForLog, type ErrorBody, MESSAGES } from './errors.ts';
export {
  InlineJobs,
  JOB_NAMES,
  type JobData,
  type JobName,
  type JobQueue,
  PgBossJobs,
  ensureJobQueues,
} from './jobs/queue.ts';
export { type ScheduledJob, SCHEDULES, startWorker, type WorkerOptions } from './jobs/worker.ts';
// The window-scan refinement's COLMAP runner, for the worker's own tests (apps/worker/test)
export { COLMAP_SCRIPT, type ColmapJob, type ColmapOutput, type ColmapRunner, createColmapRunner, PythonColmapRunner } from './scans/refine/colmap.ts';
export { ConsoleMailer, type MailMessage, type Mailer, PostmarkMailer } from './mailer.ts';
export {
  type BillingProvider,
  BillingRefusedError,
  BillingUnavailableError,
  createBillingProvider,
} from './providers/billing.ts';
export {
  type CalendarApi,
  type CalendarApis,
  CalendarAuthError,
  CalendarUnavailableError,
  createCalendarApis,
  type ExternalCalendar,
  type ExternalEvent,
  type ExternalEventInput,
  type OAuthTokens,
  type SyncPage,
} from './providers/calendar.ts';
export { FakeCalendarApi } from './providers/fakes/calendar.ts';
export { DirObjectStore } from './providers/fakes/dir-object-store.ts';
export { type AerialMeasure, type AerialRoof, AerialUnavailableError } from './providers/aerial.ts';
export {
  type ExactPrice,
  type ExactReport,
  type ExactReports,
  ExactOrderUncertainError,
  ExactReportsUnavailableError,
} from './providers/exact-reports.ts';
export { type FootprintFeature, type FootprintSource, createFootprintSource } from './providers/footprints.ts';
export { type ObjectStore, createObjectStore } from './providers/object-store.ts';
export {
  type AdCreate,
  type AdErrorKind,
  AdPlatformError,
  type AdsGoogle,
  type AdStats,
  type Circle,
} from './providers/ads-google.ts';
export { type AdsMeta, type MetaCreate } from './providers/ads-meta.ts';
export { type BroadcastMail, type BroadcastMailer } from './providers/broadcast.ts';
export { type AdImageRenderer } from './providers/ad-image.ts';
export { FakeAdsGoogle } from './providers/fakes/ads-google.ts';
export { FakeAdsMeta } from './providers/fakes/ads-meta.ts';
export { FakeBroadcastMailer } from './providers/fakes/broadcast.ts';
export { FakeAdImageRenderer } from './providers/fakes/ad-image.ts';
export { FakeAerialMeasure } from './providers/fakes/aerial.ts';
export { FakeExactReports } from './providers/fakes/exact-reports.ts';
export { FakeFootprintSource } from './providers/fakes/footprints.ts';
export { MemoryObjectStore } from './providers/fakes/object-store.ts';
export { type GeocodeResult, type Geocoder, GeocoderUnavailableError, createGeocoder } from './providers/geocoder.ts';
export {
  createRegistrar,
  type ReviewStatus,
  RegistrarRejectedError,
  RegistrarUnavailableError,
  type SubaccountRef,
  type TextingAccounts,
  type TextingBrands,
  type TextingRegistrar,
} from './providers/registrar.ts';
export { createSmsAdapter } from './providers/sms.ts';
export { parse } from './validate.ts';
export { seedDemoTask } from './scripts/seed-demo.ts';
export { createTask, type NewTask } from './tasks/service.ts';
export { systemContext } from './permissions.ts';
export { seedShowcase } from './scripts/showcase.ts';
export {
  DEMO_COMPANY_NAME,
  DEMO_COMPANY_SLUG,
  DEMO_LOGIN,
  DEMO_ROOFLINE_NUMBER,
  DEMO_USERS,
  demoWorldCounts,
  seedDemoWorld,
  type DemoWorld,
  type DemoWorldOptions,
} from './scripts/demo-world.ts';
export {
  DEMO_WINCHOICE_BRAND_COLOR,
  DEMO_WINCHOICE_LOGIN,
  DEMO_WINCHOICE_NAME,
  DEMO_WINCHOICE_NUMBER,
  DEMO_WINCHOICE_QUOTE_SLUG,
  DEMO_WINCHOICE_SLUG,
  DEMO_WINCHOICE_USERS,
  seedWinChoiceWorld,
} from './scripts/demo-winchoice.ts';
export { seedStormFixture } from './scripts/storm-fixture.ts';
export { unsubscribeKey } from './public/unsubscribe-key.ts';
export { signUnsubscribeToken } from './public/unsubscribe-token.ts';
export { createBoss, ensureStepQueue, PgBossQueue, SENDER_OPTIONS, STEP_QUEUE } from './tasks/pgboss-queue.ts';
export type { StepQueue } from './tasks/queue.ts';
export { seedFootprintFixture } from './scripts/footprint-fixture.ts';
export type { AnswerInput, Llm, LlmEvent, RouteDecision, RouteInput, TurnUsage } from './providers/llm.ts';
export { LlmUnavailableError } from './providers/llm.ts';
export type { RelayIn, RelayOut, VoiceSession } from './providers/voice-session.ts';
export type { CallControl } from './providers/call-control.ts';
export type { LineLookup } from './providers/line-lookup.ts';
export { screenCall, type ScreenInput } from './providers/call-screen.ts';
export { RelaySessions } from './front-desk/relay-sessions.ts';
export type { EngineStateSummary } from './front-desk/engine-state.ts';
export { seedRealCompany, type SeedCompanyInput, type SeedCompanyResult } from './scripts/seed-company.ts';
