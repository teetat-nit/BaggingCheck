import { ApiProperty } from '@nestjs/swagger';
import { PASSWORD_MAX_LENGTH } from '@bagcheck/contracts';
import { IsString, Length, MaxLength } from 'class-validator';

// Byte-ish upper bounds keep scrypt work bounded for hostile input (4 bytes per code point).
const PASSWORD_INPUT_MAX = PASSWORD_MAX_LENGTH * 4;

export class LoginDto {
  @ApiProperty({ example: 'sb.operator', description: 'Login id (case-insensitive)' })
  @IsString()
  @Length(3, 64)
  username!: string;

  @ApiProperty({ format: 'password' })
  @IsString()
  @Length(1, PASSWORD_INPUT_MAX)
  password!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ format: 'password' })
  @IsString()
  @Length(1, PASSWORD_INPUT_MAX)
  currentPassword!: string;

  @ApiProperty({ format: 'password', description: '10–128 characters; policy in contracts' })
  @IsString()
  @MaxLength(PASSWORD_INPUT_MAX)
  newPassword!: string;
}

export class AccessTokenResponseDto {
  @ApiProperty()
  accessToken!: string;

  @ApiProperty({ enum: ['Bearer'] })
  tokenType!: 'Bearer';

  @ApiProperty({ description: 'Seconds until the access token expires' })
  expiresIn!: number;

  @ApiProperty()
  mustChangePassword!: boolean;
}

export class AuthProviderDto {
  @ApiProperty({ example: 'local' })
  id!: string;

  @ApiProperty({ enum: ['password', 'oidc'] })
  type!: 'password' | 'oidc';
}

export class AuthProvidersResponseDto {
  @ApiProperty({ type: [AuthProviderDto] })
  providers!: AuthProviderDto[];
}
