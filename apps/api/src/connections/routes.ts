import { Router } from 'express';
import { isServiceId, type ServiceId } from '@roofline/shared';
import type { AppDeps } from '../app.ts';
import { AppError } from '../errors.ts';
import { carrierRegistrationStep } from '../account/texting/connection-step.ts';
import { requireCapability } from '../permissions.ts';
import { ConnectionTestUnavailableError, describeConnections, testConnection } from './registry.ts';

/** One live test per service per 10 seconds, for the whole process (the keys are the platform's, not a company's). */
export const TEST_GAP_MS = 10_000;

/**
 * `GET /api/connections`: every outside service's state (ConnectionsResponse). `POST /api/connections/:id/test`:
 * runs that service's cheap live test and answers the updated ConnectionView. Owner only (company_admin). Names and
 * states only: no value ever leaves the server, and no key is ever taken in (plan D1).
 */
export function connectionsRoutes(deps: AppDeps): Router {
  const router = Router();
  const lastTestAt = new Map<ServiceId, number>();

  router.get('/', requireCapability('company_admin'), async (req, res) => {
    const view = await describeConnections(deps);
    // The carrier-registration step depends on the signed-in company's texting registration (only the database knows).
    const twilio = view.services.find((s) => s.id === 'twilio');
    if (twilio) {
      const step = await carrierRegistrationStep(deps.pools, req.ctx.companyId);
      twilio.ownerSteps = twilio.ownerSteps.map((s) => (s.id === 'carrier_registration' ? step : s));
    }
    res.json(view);
  });

  router.post('/:id/test', requireCapability('company_admin'), async (req, res) => {
    const id = String(req.params['id']);
    if (!isServiceId(id)) throw new AppError(404, 'There is no such service.');
    const now = deps.clock.now().getTime();
    const last = lastTestAt.get(id);
    if (last !== undefined && now - last < TEST_GAP_MS) {
      const wait = Math.ceil((TEST_GAP_MS - (now - last)) / 1000);
      res.setHeader('Retry-After', String(wait));
      throw new AppError(429, `Wait ${wait} seconds before testing this service again.`);
    }
    lastTestAt.set(id, now);
    try {
      res.json(await testConnection(deps, id));
    } catch (err) {
      if (err instanceof ConnectionTestUnavailableError) throw new AppError(409, err.message);
      throw err;
    }
  });

  return router;
}
