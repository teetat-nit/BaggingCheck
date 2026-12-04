import { type DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { APP_CONFIG, type AppConfig } from './config/app-config.js';
import { ProblemDetailsFilter } from './common/http/problem-details.filter.js';
import { RequestLoggingInterceptor } from './common/http/request-logging.interceptor.js';
import { PrismaModule } from './common/prisma/prisma.module.js';
import { AdminModule } from './admin/admin.module.js';
import { AreasModule } from './areas/areas.module.js';
import { AuthModule } from './auth/auth.module.js';
import { HealthModule } from './health/health.module.js';
import { RecordsModule } from './records/records.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { StorageModule } from './storage/storage.module.js';
import { UsersModule } from './users/users.module.js';

/**
 * Root module. Config is injected (not read from process.env inside providers) so tests and
 * the Lambda handler can pass their own validated config.
 *
 * Module plan (spec section 3): auth, users, areas, records + photos (M3), reports and admin
 * with the audit view (M5).
 */
@Global()
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        PrismaModule,
        AuthModule.forRoot(config),
        AreasModule,
        StorageModule,
        HealthModule,
        UsersModule,
        RecordsModule,
        ReportsModule,
        AdminModule,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: RequestLoggingInterceptor },
      ],
      exports: [APP_CONFIG],
    };
  }
}
