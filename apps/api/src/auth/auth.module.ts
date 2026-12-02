import { type DynamicModule, Logger, Module, type Provider } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PrismaService } from '../common/prisma/prisma.service.js';
import type { AppConfig } from '../config/app-config.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { IdentityService } from './identity.service.js';
import { LocalAuthController } from './local/local-auth.controller.js';
import { LocalAuthService } from './local/local-auth.service.js';
import { LocalTokenService } from './local/local-token.service.js';
import { PasswordHasher } from './local/password-hasher.js';
import { LocalSigningKeys } from './local/signing-keys.js';
import { OidcTokenVerifier } from './oidc/oidc-token.verifier.js';
import type { TokenVerifier } from './principal.js';
import { RolesGuard } from './roles.guard.js';
import { TokenVerifierRegistry } from './token-verifier.registry.js';

/**
 * Authentication + authorisation (ADR-009).
 *
 * Sign-in methods are plug-ins chosen by AUTH_PROVIDERS:
 *   - `local`  → LocalTokenService (verifier) + LocalAuthService/Controller (login, refresh…)
 *   - `<id>`   → OidcTokenVerifier for an external IdP such as Entra ID (bearer tokens only;
 *                the browser signs in with the IdP directly, e.g. MSAL for Microsoft 365)
 * Guards are global, so every route is protected by default.
 */
@Module({})
export class AuthModule {
  static forRoot(config: AppConfig): DynamicModule {
    const local = config.auth.local;
    const providers: Provider[] = [
      {
        provide: IdentityService,
        useFactory: (prisma: PrismaService) => new IdentityService(prisma, config.auth.oidc),
        inject: [PrismaService],
      },
      {
        provide: TokenVerifierRegistry,
        useFactory: (...localVerifier: TokenVerifier[]) =>
          new TokenVerifierRegistry([
            ...localVerifier,
            ...config.auth.oidc.map((p) => new OidcTokenVerifier(p)),
          ]),
        inject: local ? [LocalTokenService] : [],
      },
      // Order matters: authenticate first, then authorise.
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ];

    if (local) {
      providers.push(
        {
          provide: LocalSigningKeys,
          useFactory: async () => {
            const keys = await LocalSigningKeys.create(local.signingKeyPem);
            if (keys.ephemeral && config.nodeEnv === 'development') {
              new Logger('AuthModule').warn(
                'AUTH_LOCAL_SIGNING_KEY not set: using an ephemeral key (dev only).',
              );
            }
            return keys;
          },
        },
        { provide: PasswordHasher, useValue: new PasswordHasher() },
        {
          provide: LocalTokenService,
          useFactory: (keys: LocalSigningKeys) => new LocalTokenService(local, keys),
          inject: [LocalSigningKeys],
        },
        {
          provide: LocalAuthService,
          useFactory: (prisma: PrismaService, tokens: LocalTokenService, hasher: PasswordHasher) =>
            new LocalAuthService(prisma, local, tokens, hasher),
          inject: [PrismaService, LocalTokenService, PasswordHasher],
        },
      );
    }

    return {
      module: AuthModule,
      controllers: [AuthController, ...(local ? [LocalAuthController] : [])],
      providers,
      exports: local ? [LocalTokenService, PasswordHasher] : [],
    };
  }
}
