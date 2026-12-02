import { Module } from '@nestjs/common';
import { MeController } from './me.controller.js';

/** Users and user–Area assignment (spec section 3). Admin endpoints arrive in M5. */
@Module({ controllers: [MeController] })
export class UsersModule {}
