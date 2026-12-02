import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CSRF_HEADER } from '@bagcheck/contracts';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app-config.js';
import {
  AllowDuringPasswordChange,
  Authenticated,
  CurrentPrincipal,
  Public,
  RequireCsrfHeader,
} from '../decorators.js';
import { AccessTokenResponseDto, ChangePasswordDto, LoginDto } from '../dto.js';
import type { Principal } from '../principal.js';
import { LocalAuthService } from './local-auth.service.js';
import { readCookie, refreshCookieName, refreshCookieOptions } from './refresh-cookie.js';

const csrfHeaderDoc = { name: CSRF_HEADER, required: true, description: 'Must be "1"' };

/** Local username/password sign-in. Registered only when AUTH_PROVIDERS includes `local`. */
@ApiTags('auth')
@Controller('auth')
export class LocalAuthController {
  private readonly cookieName: string;
  private readonly secure: boolean;

  constructor(
    private readonly auth: LocalAuthService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.secure = config.auth.cookieSecure;
    this.cookieName = refreshCookieName(this.secure);
  }

  @Post('login')
  @Public()
  @RequireCsrfHeader()
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with username and password; sets the refresh cookie' })
  @ApiHeader(csrfHeaderDoc)
  @ApiOkResponse({ type: AccessTokenResponseDto })
  async login(
    @Body() body: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessTokenResponseDto> {
    const result = await this.auth.login(body.username, body.password);
    if (result.refresh) {
      res.cookie(
        this.cookieName,
        result.refresh.value,
        refreshCookieOptions(this.secure, result.refresh.maxAgeMs),
      );
    }
    res.setHeader('Cache-Control', 'no-store');
    return result.tokens;
  }

  @Post('refresh')
  @Public()
  @RequireCsrfHeader()
  @HttpCode(200)
  @ApiOperation({ summary: 'New access token from the refresh cookie (rotates the cookie)' })
  @ApiHeader(csrfHeaderDoc)
  @ApiOkResponse({ type: AccessTokenResponseDto })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessTokenResponseDto> {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await this.auth.refresh(readCookie(req.header('cookie'), this.cookieName));
      if (result.refresh) {
        res.cookie(
          this.cookieName,
          result.refresh.value,
          refreshCookieOptions(this.secure, result.refresh.maxAgeMs),
        );
      }
      return result.tokens;
    } catch (err) {
      res.clearCookie(this.cookieName, refreshCookieOptions(this.secure, 0));
      throw err;
    }
  }

  @Post('logout')
  @Public()
  @RequireCsrfHeader()
  @HttpCode(204)
  @ApiOperation({ summary: 'End this session and clear the refresh cookie' })
  @ApiHeader(csrfHeaderDoc)
  @ApiNoContentResponse()
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(readCookie(req.header('cookie'), this.cookieName));
    res.clearCookie(this.cookieName, refreshCookieOptions(this.secure, 0));
  }

  @Post('password')
  @Authenticated()
  @AllowDuringPasswordChange()
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change own password; signs out other devices' })
  @ApiOkResponse({ type: AccessTokenResponseDto })
  changePassword(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ChangePasswordDto,
  ): Promise<AccessTokenResponseDto> {
    return this.auth.changePassword(principal, body.currentPassword, body.newPassword);
  }
}
