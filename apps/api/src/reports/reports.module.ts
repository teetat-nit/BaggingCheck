import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

/** Report by Lot: history, version photos, zip export (M5). */
@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
