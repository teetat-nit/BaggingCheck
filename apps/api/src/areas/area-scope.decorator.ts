import { applyDecorators, UseGuards } from '@nestjs/common';
import { areaScopeMetadata, type AreaScopeOptions } from './area-access.js';
import { AreaGuard } from './area.guard.js';

/**
 * Marks a route as Area-scoped and attaches AreaGuard to it. Route-level guards always run
 * after the global AuthGuard and RolesGuard, so the Principal is known when the Area is
 * checked, and a route cannot be Area-scoped without the check.
 *
 *   @AreaScope({ need: 'read',  lotNo: { param: 'lotNo' } })                       // GET /records/:lotNo
 *   @AreaScope({ need: 'write', lotNo: { param: 'lotNo' }, areaId: { body: 'areaId' } }) // POST .../versions
 *   @AreaScope({ need: 'admin', areaId: { param: 'id' } })                         // /admin/areas/:id/users
 */
export const AreaScope = (options: AreaScopeOptions) =>
  applyDecorators(areaScopeMetadata(options), UseGuards(AreaGuard));
