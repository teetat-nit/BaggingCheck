import { Controller, Get, HttpCode, Inject, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PrismaService } from '../common/prisma/prisma.service.js';
import { Public } from '../auth/decorators.js';

export class HealthResponseDto {
  @ApiProperty({ example: 'ok' })
  status!: 'ok';

  @ApiProperty({ required: false, enum: ['ok', 'skipped'] })
  db?: 'ok' | 'skipped';
}

/**
 * Liveness. The only public route (spec section 5).
 *
 * Cost: by default this never touches the database, so load-balancer probes, canaries and
 * dashboards cannot keep Aurora Serverless v2 from auto-pausing (section 9). A DB round
 * trip happens only when HEALTH_DB_CHECK=true AND the caller asks with ?deep=true.
 * The only @Public() business route: every other route requires a token (SEC-01/02).
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Liveness check (no DB access unless deep check is enabled)' })
  @ApiQuery({ name: 'deep', required: false, type: Boolean })
  @ApiOkResponse({ type: HealthResponseDto })
  async check(@Query('deep') deep?: string): Promise<HealthResponseDto> {
    if (deep !== 'true' || !this.config.healthDbCheck) {
      return { status: 'ok', db: 'skipped' };
    }
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', db: 'ok' };
  }
}
