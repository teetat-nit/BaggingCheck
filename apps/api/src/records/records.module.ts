import { Module } from '@nestjs/common';
import { RecordsController } from './records.controller.js';
import { RecordsService } from './records.service.js';

/** Lot records, photo upload handshake and versions (M3). Report/history endpoints: M5. */
@Module({ controllers: [RecordsController], providers: [RecordsService] })
export class RecordsModule {}
