import { createHash, randomBytes } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient, DynamicDatabase } from '../db/database-types.js';
import type { EmailService, SendEmailInput } from '../email/email-types.js';
import { createMailer, type Mailer } from '../email/mailer.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import type { ServerPlugin, WriteLifecycleEvent } from '../plugins/server-plugin.js';
import {
  insertMintedApiTokenInTransaction,
  type WriteContext,
} from '../write-engine/write-executor.js';
import {
  appendQueryParamToUrl,
  loadActiveHumanUserByIdInTransaction,
  normalizeAndValidateEmail,
  purgeExpiredAuthCodesInTransaction,
  resolveAllowedMagicLinkRedirectUrl,
  resolveVerifiedHumanUserInTransaction,
} from './identity-resolver.js';
import { signAccessToken } from './jwt.js';
import { hashPassword, MAX_PASSWORD_BYTES, verifyPassword } from './password-hash.js';

export const API_TOKEN_PREFIX = 'freebase_';
const TOKEN_RANDOM_BYTES = 32;
const MIN_PASSWORD_LENGTH = 8;
const MAX_AUTH_TOKEN_LENGTH = 512;

let cachedDummyHashPromise: Promise<string> | null = null;

export function createAuthService(options: AuthServiceOptions): AuthService;
export function createAuthService(
  dbClient: DatabaseClient,
  config: ServerConfig,
  mailer?: Mailer,
): AuthService;
export function createAuthService(
  dbClientOrOptions: DatabaseClient | AuthServiceOptions,
  maybeConfig?: ServerConfig,
  maybeMailer?: Mailer,
): AuthService {
  const {
    dbClient,
    config,
    mailer,
    emailService,
    defaultPlugins,
    onAuthEventInTransaction,
    onAfterAuthCommit,
  } = isAuthServiceOptions(dbClientOrOptions)
    ? {
        dbClient: dbClientOrOptions.dbClient,
        config: dbClientOrOptions.config,
        mailer: dbClientOrOptions.mailer ?? createMailer(dbClientOrOptions.config),
        emailService: dbClientOrOptions.emailService,
        defaultPlugins: dbClientOrOptions.plugins ?? [],
        onAuthEventInTransaction: dbClientOrOptions.onAuthEventInTransaction,
        onAfterAuthCommit: dbClientOrOptions.onAfterAuthCommit,
      }
    : {
        dbClient: dbClientOrOptions,
        config: maybeConfig as ServerConfig,
        mailer: maybeMailer ?? createMailer(maybeConfig as ServerConfig),
        emailService: undefined,
        defaultPlugins: [] as readonly ServerPlugin[],
        onAuthEventInTransaction: undefined,
        onAfterAuthCommit: undefined,
      };

  const schema = config.databaseSchema;
  const providers = new Map<string, SignInProvider>();

  const defaultPasswordProvider = new PasswordSignInProvider(dbClient, schema);
  providers.set(defaultPasswordProvider.name, defaultPasswordProvider);
  const defaultMagicLinkProvider = new MagicLinkSignInProvider(dbClient, config);
  providers.set(defaultMagicLinkProvider.name, defaultMagicLinkProvider);
  const defaultOAuthCodeProvider = new OAuthCodeSignInProvider(dbClient, schema);
  providers.set(defaultOAuthCodeProvider.name, defaultOAuthCodeProvider);

  const runAfterAuthCommit = async (event: AuthTriggerEvent): Promise<void> => {
    if (!onAfterAuthCommit) {
      return;
    }
    try {
      await onAfterAuthCommit(event);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'auth.after_commit_hook_failed',
          action: event.action,
          message: err instanceof Error ? err.message : 'Unknown auth hook error',
        }),
      );
    }
  };

  return {
    registerProvider(provider: SignInProvider): void {
      providers.set(provider.name, provider);
    },

    async login(
      providerName = 'password',
      credentials: Record<string, unknown> = {},
    ): Promise<LoginResult> {
      const provider = providers.get(providerName);
      if (!provider) {
        throw new AppError(
          'BAD_REQUEST',
          `Unsupported sign-in provider "${providerName}"`,
        );
      }

      const verifiedUser = await provider.authenticate(credentials);

      const accessToken = signAccessToken(
        verifiedUser.id,
        config.jwtSecret,
        config.accessTokenTtlSeconds,
      );
      const refreshToken = generateRandomToken();
      const refreshTokenHash = sha256Hex(refreshToken);
      const expiresAt = new Date(
        Date.now() + config.refreshTokenTtlSeconds * 1000,
      ).toISOString();

      const authEvent: AuthTriggerEvent = {
        action: 'login',
        userId: verifiedUser.id,
        userKind: verifiedUser.kind,
        isAdmin: verifiedUser.is_admin,
      };

      try {
        await dbClient.withTimeout(async (trx) => {
          await sql`
            INSERT INTO ${sql.id(schema, 'system_sessions')} (
              user_id,
              refresh_token_hash,
              expires_at
            )
            VALUES (
              ${verifiedUser.id}::uuid,
              ${refreshTokenHash},
              ${expiresAt}::timestamptz
            )
          `.execute(trx);

          if (onAuthEventInTransaction) {
            await onAuthEventInTransaction(trx, authEvent);
          }
        });
      } catch (err) {
        throw mapDatabaseError(err);
      }

      await runAfterAuthCommit(authEvent);

      return {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: config.accessTokenTtlSeconds,
        user: {
          id: verifiedUser.id,
          email: verifiedUser.email,
          kind: verifiedUser.kind,
          is_admin: verifiedUser.is_admin,
        },
      };
    },

    async refresh(refreshToken: string): Promise<RefreshResult> {
      if (
        typeof refreshToken !== 'string' ||
        refreshToken.trim().length === 0 ||
        refreshToken.length > MAX_AUTH_TOKEN_LENGTH
      ) {
        throw new AppError('UNAUTHORIZED', 'Invalid or expired refresh token');
      }

      const incomingHash = sha256Hex(refreshToken);
      const nextRefreshToken = generateRandomToken();
      const nextRefreshTokenHash = sha256Hex(nextRefreshToken);
      const nextExpiresAt = new Date(
        Date.now() + config.refreshTokenTtlSeconds * 1000,
      ).toISOString();

      const userId = await dbClient.withTimeout(async (trx) => {
        const rotated = await sql<{ user_id: string }>`
          DELETE FROM ${sql.id(schema, 'system_sessions')} s
          USING ${sql.id(schema, 'system_users')} u
          WHERE s.refresh_token_hash = ${incomingHash}
            AND s.expires_at > now()
            AND u.id = s.user_id
            AND u.status = 'active'
          RETURNING s.user_id
        `.execute(trx);

        const matched = rotated.rows[0];
        if (!matched) {
          await sql`
            DELETE FROM ${sql.id(schema, 'system_sessions')}
            WHERE refresh_token_hash = ${incomingHash}
          `.execute(trx);
          throw new AppError('UNAUTHORIZED', 'Invalid or expired refresh token');
        }

        await sql`
          INSERT INTO ${sql.id(schema, 'system_sessions')} (
            user_id,
            refresh_token_hash,
            expires_at
          )
          VALUES (
            ${matched.user_id}::uuid,
            ${nextRefreshTokenHash},
            ${nextExpiresAt}::timestamptz
          )
        `.execute(trx);

        return matched.user_id;
      });

      const accessToken = signAccessToken(
        userId,
        config.jwtSecret,
        config.accessTokenTtlSeconds,
      );

      return {
        access_token: accessToken,
        refresh_token: nextRefreshToken,
        expires_in: config.accessTokenTtlSeconds,
      };
    },

    async logout(refreshToken: string): Promise<{ success: true }> {
      if (
        typeof refreshToken === 'string' &&
        refreshToken.trim().length > 0 &&
        refreshToken.length <= MAX_AUTH_TOKEN_LENGTH
      ) {
        const tokenHash = sha256Hex(refreshToken);
        let authEvent: AuthTriggerEvent | null = null;
        try {
          authEvent = await dbClient.withTimeout(async (trx) => {
            const deleted = await sql<{
              user_id: string;
              kind: 'human' | 'ai';
              is_admin: boolean;
            }>`
              DELETE FROM ${sql.id(schema, 'system_sessions')} s
              USING ${sql.id(schema, 'system_users')} u
              WHERE s.refresh_token_hash = ${tokenHash}
                AND u.id = s.user_id
              RETURNING s.user_id, u.kind, u.is_admin
            `.execute(trx);

            const deletedRow = deleted.rows[0];
            if (!deletedRow) {
              return null;
            }

            const event: AuthTriggerEvent = {
              action: 'logout',
              userId: deletedRow.user_id,
              userKind: deletedRow.kind,
              isAdmin: deletedRow.is_admin,
            };

            if (onAuthEventInTransaction) {
              await onAuthEventInTransaction(trx, event);
            }

            return event;
          });
        } catch (err) {
          throw mapDatabaseError(err);
        }

        if (authEvent) {
          await runAfterAuthCommit(authEvent);
        }
      }

      return { success: true };
    },

    async requestPasswordReset(email: string): Promise<{ success: true }> {
      if (typeof email !== 'string' || email.trim().length === 0) {
        throw new AppError('BAD_REQUEST', 'Email is required');
      }

      const normalizedEmail = email.trim().toLowerCase();
      const rawToken = generateRandomToken();
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(
        Date.now() + config.passwordResetTtlSeconds * 1000,
      ).toISOString();

      const targetEmail = await dbClient.withTimeout(async (trx) => {
        const lookup = await sql<{ id: string; email: string }>`
          SELECT id, email
          FROM ${sql.id(schema, 'system_users')}
          WHERE LOWER(email) = LOWER(${normalizedEmail})
            AND status = 'active'
            AND kind = 'human'
            AND email IS NOT NULL
          LIMIT 1
          FOR UPDATE
        `.execute(trx);

        const user = lookup.rows[0];
        if (!user) {
          return null;
        }

        await sql`
          DELETE FROM ${sql.id(schema, 'system_password_resets')}
          WHERE user_id = ${user.id}::uuid
            AND expires_at <= now()
        `.execute(trx);

        const recentCheck = await sql<{ id: string }>`
          SELECT id
          FROM ${sql.id(schema, 'system_password_resets')}
          WHERE user_id = ${user.id}::uuid
            AND used_at IS NULL
            AND expires_at > now()
            AND created_at > now() - interval '60 seconds'
          LIMIT 1
        `.execute(trx);

        if (recentCheck.rows.length > 0) {
          return null;
        }

        await sql`
          UPDATE ${sql.id(schema, 'system_password_resets')}
          SET used_at = now()
          WHERE user_id = ${user.id}::uuid
            AND used_at IS NULL
        `.execute(trx);

        await sql`
          INSERT INTO ${sql.id(schema, 'system_password_resets')} (
            user_id,
            token_hash,
            expires_at
          )
          VALUES (
            ${user.id}::uuid,
            ${tokenHash},
            ${expiresAt}::timestamptz
          )
        `.execute(trx);

        return user.email;
      });

      if (!targetEmail) {
        return { success: true };
      }

      const resetLink = appendQueryParamToUrl(
        config.passwordResetUrlBase,
        'token',
        rawToken,
      );
      const ttlMinutes = Math.max(1, Math.round(config.passwordResetTtlSeconds / 60));
      const message = buildBrandedAuthEmail({
        to: targetEmail,
        url: resetLink,
        expiresInMinutes: ttlMinutes,
        templateId: config.emailPasswordResetTemplateId,
        subjectOverride: config.emailPasswordResetSubject,
        defaultSubject: 'Reset your password',
        textTemplate: config.emailPasswordResetText,
        htmlTemplate: config.emailPasswordResetHtml,
        defaultText: `Use the following link to reset your password:\n\n${resetLink}\n\nThis link expires in ${ttlMinutes} minutes.`,
      });

      await deliverAuthEmail({ emailService, mailer }, message);

      return { success: true };
    },

    async confirmPasswordReset(
      token: string,
      newPassword: string,
    ): Promise<{ success: true }> {
      if (typeof token !== 'string' || token.trim().length === 0) {
        throw new AppError('BAD_REQUEST', 'Invalid or expired password reset token');
      }

      if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
        );
      }

      if (Buffer.byteLength(newPassword, 'utf8') > MAX_PASSWORD_BYTES) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Password must not exceed ${MAX_PASSWORD_BYTES} bytes`,
        );
      }

      if (token.length > MAX_AUTH_TOKEN_LENGTH) {
        throw new AppError('BAD_REQUEST', 'Invalid or expired password reset token');
      }

      const tokenHash = sha256Hex(token);

      let authEvent: AuthTriggerEvent;
      try {
        authEvent = await dbClient.withTimeout(async (trx) => {
          const claimed = await sql<{
            user_id: string;
            kind: 'human' | 'ai';
            is_admin: boolean;
          }>`
            UPDATE ${sql.id(schema, 'system_password_resets')} pr
            SET used_at = now()
            FROM ${sql.id(schema, 'system_users')} u
            WHERE pr.token_hash = ${tokenHash}
              AND pr.used_at IS NULL
              AND pr.expires_at > now()
              AND u.id = pr.user_id
              AND u.status = 'active'
            RETURNING pr.user_id, u.kind, u.is_admin
          `.execute(trx);

          const resetRow = claimed.rows[0];
          if (!resetRow) {
            throw new AppError('BAD_REQUEST', 'Invalid or expired password reset token');
          }

          const newPasswordHash = await hashPassword(newPassword);

          await sql`
            UPDATE ${sql.id(schema, 'system_users')}
            SET password_hash = ${newPasswordHash},
                updated_at = now()
            WHERE id = ${resetRow.user_id}::uuid
          `.execute(trx);

          await sql`
            DELETE FROM ${sql.id(schema, 'system_password_resets')}
            WHERE user_id = ${resetRow.user_id}::uuid
              AND (expires_at <= now() OR used_at IS NULL)
          `.execute(trx);

          await sql`
            DELETE FROM ${sql.id(schema, 'system_sessions')}
            WHERE user_id = ${resetRow.user_id}::uuid
          `.execute(trx);

          await sql`
            DELETE FROM ${sql.id(schema, 'system_auth_codes')}
            WHERE user_id = ${resetRow.user_id}::uuid
          `.execute(trx);

          const event: AuthTriggerEvent = {
            action: 'password_reset',
            userId: resetRow.user_id,
            userKind: resetRow.kind,
            isAdmin: resetRow.is_admin,
          };

          if (onAuthEventInTransaction) {
            await onAuthEventInTransaction(trx, event);
          }

          return event;
        });
      } catch (err) {
        throw mapDatabaseError(err);
      }

      await runAfterAuthCommit(authEvent);

      return { success: true };
    },

    async requestMagicLink(
      email: string,
      redirectTo?: string,
    ): Promise<{ success: true }> {
      const normalizedEmail = normalizeAndValidateEmail(email, 'BAD_REQUEST');
      const targetRedirectBase = resolveAllowedMagicLinkRedirectUrl(redirectTo, config);
      const rawToken = generateRandomToken();
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(
        Date.now() + config.magicLinkTtlSeconds * 1000,
      ).toISOString();

      const targetEmail = await dbClient.withTimeout(async (trx) => {
        await purgeExpiredAuthCodesInTransaction(trx, schema);

        await sql`
          SELECT pg_advisory_xact_lock(hashtextextended(${`magic_link:${normalizedEmail}`}, 0))
        `.execute(trx);

        const lookup = await sql<{
          id: string;
          email: string;
          kind: 'human' | 'ai';
          status: 'active' | 'suspended';
        }>`
          SELECT id, email, kind, status
          FROM ${sql.id(schema, 'system_users')}
          WHERE LOWER(email) = LOWER(${normalizedEmail})
            AND email IS NOT NULL
          LIMIT 1
        `.execute(trx);

        const existingUser = lookup.rows[0];
        if (existingUser) {
          if (existingUser.status !== 'active' || existingUser.kind !== 'human') {
            return null;
          }
        } else if (config.authSignupMode !== 'open') {
          return null;
        }

        await sql`
          DELETE FROM ${sql.id(schema, 'system_auth_codes')}
          WHERE kind = 'magic_link'
            AND LOWER(email) = LOWER(${normalizedEmail})
            AND expires_at <= now()
        `.execute(trx);

        const recentCheck = await sql<{ id: string }>`
          SELECT id
          FROM ${sql.id(schema, 'system_auth_codes')}
          WHERE kind = 'magic_link'
            AND LOWER(email) = LOWER(${normalizedEmail})
            AND used_at IS NULL
            AND expires_at > now()
            AND created_at > now() - interval '60 seconds'
          LIMIT 1
        `.execute(trx);

        if (recentCheck.rows.length > 0) {
          return null;
        }

        await sql`
          DELETE FROM ${sql.id(schema, 'system_auth_codes')}
          WHERE kind = 'magic_link'
            AND LOWER(email) = LOWER(${normalizedEmail})
            AND used_at IS NULL
        `.execute(trx);

        await sql`
          INSERT INTO ${sql.id(schema, 'system_auth_codes')} (
            kind,
            token_hash,
            user_id,
            email,
            expires_at
          )
          VALUES (
            'magic_link',
            ${tokenHash},
            ${existingUser ? existingUser.id : null}::uuid,
            ${normalizedEmail},
            ${expiresAt}::timestamptz
          )
        `.execute(trx);

        return existingUser?.email ?? normalizedEmail;
      });

      if (!targetEmail) {
        return { success: true };
      }

      const magicLink = appendQueryParamToUrl(targetRedirectBase, 'token', rawToken);
      const ttlMinutes = Math.max(1, Math.round(config.magicLinkTtlSeconds / 60));
      const message = buildBrandedAuthEmail({
        to: targetEmail,
        url: magicLink,
        expiresInMinutes: ttlMinutes,
        templateId: config.emailMagicLinkTemplateId,
        subjectOverride: config.emailMagicLinkSubject,
        defaultSubject: 'Your sign-in link',
        textTemplate: config.emailMagicLinkText,
        htmlTemplate: config.emailMagicLinkHtml,
        defaultText: `Use the following link to sign in:\n\n${magicLink}\n\nThis link expires in ${ttlMinutes} minutes.`,
      });

      await deliverAuthEmail({ emailService, mailer }, message);

      return { success: true };
    },

    async mintApiToken(
      body: unknown,
      writeCtx: WriteContext,
      plugins?: readonly ServerPlugin[],
    ): Promise<MintApiTokenResult> {
      const effectivePlugins = plugins ?? defaultPlugins;
      const rawToken = `${API_TOKEN_PREFIX}${generateRandomToken()}`;
      const tokenPrefix = rawToken.slice(0, 12);
      const tokenHash = sha256Hex(rawToken);

      let committed: { record: Record<string, unknown>; event: WriteLifecycleEvent };
      try {
        committed = await dbClient.withTimeout(async (trx) => {
          const minted = await insertMintedApiTokenInTransaction(
            trx,
            body,
            { tokenPrefix, tokenHash },
            writeCtx,
          );
          for (const plugin of effectivePlugins) {
            if (plugin.onBeforeCommit) {
              await plugin.onBeforeCommit(trx, [minted.event]);
            }
          }
          return minted;
        });
      } catch (err) {
        throw mapDatabaseError(err);
      }

      for (const plugin of effectivePlugins) {
        if (plugin.onAfterWrite) {
          try {
            await plugin.onAfterWrite([committed.event]);
          } catch (err) {
            console.error(
              JSON.stringify({
                level: 'error',
                event: 'plugin.after_write_failed',
                plugin: plugin.name,
                message: err instanceof Error ? err.message : 'Unknown plugin error',
              }),
            );
          }
        }
      }

      return {
        token: rawToken,
        api_token: committed.record,
      };
    },
  };
}

export function createPasswordSignInProvider(
  dbClient: DatabaseClient,
  schemaName = 'public',
): SignInProvider {
  return new PasswordSignInProvider(dbClient, schemaName);
}

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function generateRandomToken(): string {
  return randomBytes(TOKEN_RANDOM_BYTES).toString('base64url');
}

export class PasswordSignInProvider implements SignInProvider {
  public readonly name = 'password';

  private readonly dbClient: DatabaseClient;
  private readonly schemaName: string;

  constructor(dbClient: DatabaseClient, schemaName = 'public') {
    this.dbClient = dbClient;
    this.schemaName = schemaName;
  }

  public async authenticate(credentials: Record<string, unknown>): Promise<VerifiedUser> {
    const rawEmail = credentials.email;
    const rawPassword = credentials.password;

    if (
      typeof rawEmail !== 'string' ||
      rawEmail.trim().length === 0 ||
      typeof rawPassword !== 'string' ||
      rawPassword.length === 0
    ) {
      throw new AppError('BAD_REQUEST', 'Email and password are required');
    }

    if (Buffer.byteLength(rawPassword, 'utf8') > MAX_PASSWORD_BYTES) {
      throw new AppError('UNAUTHORIZED', 'Invalid email or password');
    }

    const normalizedEmail = rawEmail.trim().toLowerCase();

    const lookup = await this.dbClient.withTimeout(async (trx) => {
      return sql<PasswordLookupRow>`
        SELECT id, email, password_hash, kind, is_admin, status
        FROM ${sql.id(this.schemaName, 'system_users')}
        WHERE LOWER(email) = LOWER(${normalizedEmail})
        LIMIT 1
      `.execute(trx);
    });

    const user = lookup.rows[0];
    if (
      !user ||
      user.status !== 'active' ||
      user.kind !== 'human' ||
      !user.password_hash
    ) {
      const dummyHash = await getDummyPasswordHash();
      await verifyPassword(rawPassword, dummyHash);
      throw new AppError('UNAUTHORIZED', 'Invalid email or password');
    }

    const matches = await verifyPassword(rawPassword, user.password_hash);
    if (!matches) {
      throw new AppError('UNAUTHORIZED', 'Invalid email or password');
    }

    return {
      id: user.id,
      email: user.email,
      kind: user.kind,
      is_admin: user.is_admin,
    };
  }
}

export class MagicLinkSignInProvider implements SignInProvider {
  public readonly name = 'magic_link';

  private readonly dbClient: DatabaseClient;
  private readonly config: Pick<
    ServerConfig,
    'databaseSchema' | 'authSignupMode' | 'authDefaultRole'
  >;

  constructor(
    dbClient: DatabaseClient,
    config: Pick<ServerConfig, 'databaseSchema' | 'authSignupMode' | 'authDefaultRole'>,
  ) {
    this.dbClient = dbClient;
    this.config = config;
  }

  public async authenticate(credentials: Record<string, unknown>): Promise<VerifiedUser> {
    const rawToken = credentials.token;
    if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
      throw new AppError('BAD_REQUEST', 'Magic link token is required');
    }

    const trimmedToken = rawToken.trim();
    if (trimmedToken.length > MAX_AUTH_TOKEN_LENGTH) {
      throw new AppError('UNAUTHORIZED', 'Invalid or expired magic link token');
    }

    const tokenHash = sha256Hex(trimmedToken);
    const schema = this.config.databaseSchema;

    return this.dbClient.withTimeout(async (trx) => {
      const claimed = await sql<{
        id: string;
        user_id: string | null;
        email: string | null;
      }>`
        UPDATE ${sql.id(schema, 'system_auth_codes')}
        SET used_at = now()
        WHERE token_hash = ${tokenHash}
          AND kind = 'magic_link'
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING id, user_id, email
      `.execute(trx);

      const authCode = claimed.rows[0];
      if (!authCode) {
        throw new AppError('UNAUTHORIZED', 'Invalid or expired magic link token');
      }

      let verifiedUser: VerifiedUser;

      if (authCode.user_id) {
        verifiedUser = await loadActiveHumanUserByIdInTransaction(
          trx,
          schema,
          authCode.user_id,
          'Invalid or expired magic link token',
        );

        if (
          verifiedUser.email === null ||
          authCode.email === null ||
          verifiedUser.email.toLowerCase() !== authCode.email.toLowerCase()
        ) {
          throw new AppError('UNAUTHORIZED', 'Invalid or expired magic link token');
        }
      } else {
        verifiedUser = await resolveVerifiedHumanUserInTransaction(trx, {
          schemaName: schema,
          signupMode: this.config.authSignupMode,
          defaultRoleName: this.config.authDefaultRole,
          email: authCode.email,
          emailVerified: true,
        });
      }

      if (authCode.email) {
        await sql`
          DELETE FROM ${sql.id(schema, 'system_auth_codes')}
          WHERE kind = 'magic_link'
            AND LOWER(email) = LOWER(${authCode.email})
            AND (expires_at <= now() OR used_at IS NOT NULL)
        `.execute(trx);
      }

      await purgeExpiredAuthCodesInTransaction(trx, schema);

      return verifiedUser;
    });
  }
}

export class OAuthCodeSignInProvider implements SignInProvider {
  public readonly name = 'oauth';

  private readonly dbClient: DatabaseClient;
  private readonly schemaName: string;

  constructor(dbClient: DatabaseClient, schemaName = 'public') {
    this.dbClient = dbClient;
    this.schemaName = schemaName;
  }

  public async authenticate(credentials: Record<string, unknown>): Promise<VerifiedUser> {
    const rawCode = credentials.code;
    if (typeof rawCode !== 'string' || rawCode.trim().length === 0) {
      throw new AppError('BAD_REQUEST', 'OAuth code is required');
    }

    const trimmedCode = rawCode.trim();
    if (trimmedCode.length > MAX_AUTH_TOKEN_LENGTH) {
      throw new AppError('UNAUTHORIZED', 'Invalid or expired OAuth code');
    }

    const tokenHash = sha256Hex(trimmedCode);
    const schema = this.schemaName;

    return this.dbClient.withTimeout(async (trx) => {
      const claimed = await sql<{
        user_id: string | null;
      }>`
        UPDATE ${sql.id(schema, 'system_auth_codes')}
        SET used_at = now()
        WHERE token_hash = ${tokenHash}
          AND kind = 'oauth_code'
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING user_id
      `.execute(trx);

      const authCode = claimed.rows[0];
      if (!authCode?.user_id) {
        throw new AppError('UNAUTHORIZED', 'Invalid or expired OAuth code');
      }

      const verifiedUser = await loadActiveHumanUserByIdInTransaction(
        trx,
        schema,
        authCode.user_id,
        'Invalid or expired OAuth code',
      );

      await sql`
        DELETE FROM ${sql.id(schema, 'system_auth_codes')}
        WHERE kind = 'oauth_code'
          AND user_id = ${verifiedUser.id}::uuid
          AND (expires_at <= now() OR used_at IS NOT NULL)
      `.execute(trx);

      await purgeExpiredAuthCodesInTransaction(trx, schema);

      return verifiedUser;
    });
  }
}

function buildBrandedAuthEmail(options: BrandedAuthEmailOptions): SendEmailInput {
  if (options.templateId) {
    return {
      to: options.to,
      templateId: options.templateId,
      templateData: {
        url: options.url,
        expiresInMinutes: options.expiresInMinutes,
        email: options.to,
      },
      ...(options.subjectOverride ? { subject: options.subjectOverride } : {}),
    };
  }

  const subject = options.subjectOverride ?? options.defaultSubject;

  if (options.textTemplate || options.htmlTemplate) {
    const vars = {
      url: options.url,
      expiresInMinutes: String(options.expiresInMinutes),
      email: options.to,
    };
    return {
      to: options.to,
      subject,
      text: options.textTemplate
        ? renderAuthEmailTemplate(options.textTemplate, vars, false)
        : options.defaultText,
      ...(options.htmlTemplate
        ? { html: renderAuthEmailTemplate(options.htmlTemplate, vars, true) }
        : {}),
    };
  }

  return {
    to: options.to,
    subject,
    text: options.defaultText,
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return char;
    }
  });
}

function renderAuthEmailTemplate(
  template: string,
  vars: { url: string; expiresInMinutes: string; email: string },
  escapeForHtml: boolean,
): string {
  const format = (value: string): string => (escapeForHtml ? escapeHtml(value) : value);
  return template.replace(/\{\{(url|expires_in_minutes|email)\}\}/g, (_, key: string) => {
    switch (key) {
      case 'url':
        return format(vars.url);
      case 'expires_in_minutes':
        return format(vars.expiresInMinutes);
      case 'email':
        return format(vars.email);
      default:
        return '';
    }
  });
}

async function deliverAuthEmail(
  delivery: { emailService?: EmailService; mailer: Mailer },
  message: SendEmailInput,
): Promise<void> {
  try {
    if (delivery.emailService) {
      await delivery.emailService.enqueueSystemEmail(message);
    } else {
      const toList = Array.isArray(message.to) ? message.to : [message.to];
      const ccList =
        message.cc === undefined
          ? undefined
          : Array.isArray(message.cc)
            ? message.cc
            : [message.cc];
      const bccList =
        message.bcc === undefined
          ? undefined
          : Array.isArray(message.bcc)
            ? message.bcc
            : [message.bcc];

      await delivery.mailer.send({
        to: toList[0] ?? '',
        ...(toList.length > 1 ? { toAddresses: toList } : {}),
        ...(message.from !== undefined ? { from: message.from } : {}),
        ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
        ...(ccList !== undefined ? { cc: ccList } : {}),
        ...(bccList !== undefined ? { bcc: bccList } : {}),
        subject: message.subject ?? '',
        text: message.text ?? '',
        ...(message.html !== undefined ? { html: message.html } : {}),
        ...(message.templateId !== undefined ? { templateId: message.templateId } : {}),
        ...(message.templateData !== undefined
          ? { templateData: message.templateData }
          : {}),
        ...(message.idempotencyKey !== undefined
          ? { idempotencyKey: message.idempotencyKey }
          : {}),
      });
    }
  } catch {
    process.stderr.write(
      `${JSON.stringify({ level: 'error', event: 'email.send_failed' })}\n`,
    );
  }
}

function getDummyPasswordHash(): Promise<string> {
  if (!cachedDummyHashPromise) {
    cachedDummyHashPromise = hashPassword('dummy-timing-guard-password-v1');
  }
  return cachedDummyHashPromise;
}

function isAuthServiceOptions(
  value: DatabaseClient | AuthServiceOptions,
): value is AuthServiceOptions {
  return 'dbClient' in value && 'config' in value;
}

export interface VerifiedUser {
  id: string;
  email: string | null;
  kind: 'human' | 'ai';
  is_admin: boolean;
}

export interface SignInProvider {
  readonly name: string;
  authenticate(credentials: Record<string, unknown>): Promise<VerifiedUser>;
}

export interface LoginResult {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: VerifiedUser;
}

export interface RefreshResult {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export interface MintApiTokenInput {
  user_id?: string;
  name: string;
  expires_at?: string | null;
  expires_in_seconds?: number;
}

export interface MintApiTokenResult {
  token: string;
  api_token: Record<string, unknown>;
}

export interface AuthTriggerEvent {
  action: 'login' | 'logout' | 'password_reset';
  userId: string;
  userKind: 'human' | 'ai';
  isAdmin: boolean;
}

export interface AuthServiceOptions {
  dbClient: DatabaseClient;
  config: ServerConfig;
  mailer?: Mailer;
  emailService?: EmailService;
  plugins?: readonly ServerPlugin[];
  onAuthEventInTransaction?: (
    trx: Transaction<DynamicDatabase>,
    event: AuthTriggerEvent,
  ) => Promise<void> | void;
  onAfterAuthCommit?: (event: AuthTriggerEvent) => Promise<void> | void;
}

export interface AuthService {
  registerProvider(provider: SignInProvider): void;
  login(
    providerName?: string,
    credentials?: Record<string, unknown>,
  ): Promise<LoginResult>;
  refresh(refreshToken: string): Promise<RefreshResult>;
  logout(refreshToken: string): Promise<{ success: true }>;
  requestPasswordReset(email: string): Promise<{ success: true }>;
  confirmPasswordReset(token: string, newPassword: string): Promise<{ success: true }>;
  requestMagicLink(email: string, redirectTo?: string): Promise<{ success: true }>;
  mintApiToken(
    body: unknown,
    writeCtx: WriteContext,
    plugins?: readonly ServerPlugin[],
  ): Promise<MintApiTokenResult>;
}

interface PasswordLookupRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  kind: 'human' | 'ai';
  is_admin: boolean;
  status: 'active' | 'suspended';
}

interface BrandedAuthEmailOptions {
  to: string;
  url: string;
  expiresInMinutes: number;
  templateId?: string;
  subjectOverride?: string;
  defaultSubject: string;
  textTemplate?: string;
  htmlTemplate?: string;
  defaultText: string;
}
