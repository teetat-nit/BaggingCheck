import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { OBJECT_STORE } from './object-store.js';
import { S3ObjectStore } from './s3-object-store.js';

/** One S3 client per process (reused across Lambda invocations). Tests override OBJECT_STORE. */
@Global()
@Module({
  providers: [
    {
      provide: OBJECT_STORE,
      useFactory: (config: AppConfig) => new S3ObjectStore(config.storage),
      inject: [APP_CONFIG],
    },
  ],
  exports: [OBJECT_STORE],
})
export class StorageModule {}
