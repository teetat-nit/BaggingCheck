import { Module } from '@nestjs/common';
import { RecentController } from './recent.controller.js';
import { RecordsController } from './records.controller.js';
import { RecordsService } from './records.service.js';

/** Lot records, photo upload handshake, versions (M3) and my recent saves (M4). */
@Module({ controllers: [RecordsController, RecentController], providers: [RecordsService] })
export class RecordsModule {}
