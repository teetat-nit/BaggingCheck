import { Global, Module } from '@nestjs/common';
import { AreaGuard } from './area.guard.js';
import { AreaAccessService } from './area-access.service.js';
import { AreasController } from './areas.controller.js';

/**
 * Area master read side + Area access (M2). Global so any feature module (records, photos,
 * reports, admin) can put @AreaScope(...) on a route without importing this module.
 * Area admin CRUD is in AdminModule (M5).
 */
@Global()
@Module({
  controllers: [AreasController],
  providers: [AreaAccessService, AreaGuard],
  exports: [AreaAccessService, AreaGuard],
})
export class AreasModule {}
