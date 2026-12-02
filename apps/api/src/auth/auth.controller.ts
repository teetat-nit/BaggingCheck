import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { Public } from './decorators.js';
import { AuthProvidersResponseDto } from './dto.js';

/**
 * Lists enabled sign-in methods so the web app can show a password form and/or a
 * "Sign in with Microsoft" button without a rebuild. Config only: no DB access.
 */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private readonly body: AuthProvidersResponseDto;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.body = {
      providers: [
        ...(config.auth.local ? [{ id: 'local', type: 'password' as const }] : []),
        ...config.auth.oidc.map((p) => ({ id: p.id, type: 'oidc' as const })),
      ],
    };
  }

  @Get('providers')
  @Public()
  @ApiOperation({ summary: 'Enabled sign-in methods' })
  @ApiOkResponse({ type: AuthProvidersResponseDto })
  providers(): AuthProvidersResponseDto {
    return this.body;
  }
}
