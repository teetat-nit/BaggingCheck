import 'reflect-metadata';
import {
  BadRequestException,
  ConsoleLogger,
  type INestApplication,
  type LogLevel as NestLogLevel,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { CSRF_HEADER } from '@bagcheck/contracts';
import { AppModule } from './app.module.js';
import { CORRELATION_HEADER, correlationIdMiddleware } from './common/http/correlation-id.js';
import type { AppConfig, LogLevel } from './config/app-config.js';
import { API_PREFIX } from './api-prefix.js';

export { API_PREFIX } from './api-prefix.js';

const NEST_LEVELS: Record<LogLevel, NestLogLevel[]> = {
  debug: ['debug', 'log', 'warn', 'error', 'fatal'],
  info: ['log', 'warn', 'error', 'fatal'],
  warn: ['warn', 'error', 'fatal'],
  error: ['error', 'fatal'],
};

/**
 * Builds the Nest app. Shared by the local server (main.ts), the Lambda handler (M6) and
 * tests, so security settings cannot drift between environments.
 */
export const createApp = async (config: AppConfig): Promise<INestApplication> => {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    bodyParser: false,
    logger: new ConsoleLogger({
      // JSON lines outside local dev so CloudWatch Logs Insights can query fields (section 12).
      json: config.nodeEnv !== 'development',
      logLevels: NEST_LEVELS[config.logLevel],
    }),
  });

  app.disable('x-powered-by');
  // SEC-15: small JSON bodies only. Photos never pass through the API (presigned S3, ADR-003).
  app.useBodyParser('json', { limit: '64kb' });
  app.use(correlationIdMiddleware);

  // SEC-10: exact origins from config; a wildcard is rejected when config loads.
  // credentials=true only so the httpOnly refresh cookie works when the web app and API are
  // on different origins of the same site (ADR-009). Safe because origins are an exact list.
  app.enableCors({
    origin: config.corsAllowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'Idempotency-Key',
      CORRELATION_HEADER,
      CSRF_HEADER,
    ],
    exposedHeaders: [CORRELATION_HEADER, 'Retry-After'],
    credentials: true,
    maxAge: 600,
  });

  app.setGlobalPrefix(API_PREFIX);

  // SEC-15: unknown properties are rejected, not silently dropped.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? {}))),
    }),
  );

  if (config.nodeEnv !== 'production') {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('BagCheck API').setVersion('1.0.0').addBearerAuth().build(),
    );
    SwaggerModule.setup('api/docs', app, doc);
  }

  app.enableShutdownHooks();
  return app;
};
