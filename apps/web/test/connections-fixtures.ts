import type { ConnectionsResponse, ConnectionView, ServiceId } from '../src/features/settings/connections-types.ts';

/** One service's row as GET /api/connections sends it. Pass what differs. */
export function service(id: ServiceId, over: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id,
    label: id,
    state: 'not_set',
    mode: 'off',
    powers: [],
    settings: [],
    missing: [],
    ownerSteps: [],
    lastError: null,
    lastTest: null,
    testable: false,
    ...over,
  };
}

/** The whole answer. */
export function connectionsBody(services: ConnectionView[], over: Partial<ConnectionsResponse> = {}): ConnectionsResponse {
  return { demoMode: false, publicBaseUrl: 'http://localhost:4500', publicReachable: null, services, ...over };
}

/** A route that answers the connections read with these services. */
export function connectionsRoute(services: ConnectionView[], over: Partial<ConnectionsResponse> = {}) {
  return { 'GET /api/connections': () => ({ body: connectionsBody(services, over) }) };
}
