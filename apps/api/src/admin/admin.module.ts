import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

/** Area admin: Area master + rules, user–Area roles, audit view (M5). */
@Module({ controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}
