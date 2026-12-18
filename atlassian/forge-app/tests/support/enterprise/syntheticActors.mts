/**
 * Test support (runtime builder F): SYNTHETIC actors and an in-test HMAC / install-secret provider. Nothing here is real identity: the account strings are
 * `SYN_*` fixtures and the secrets are literals that exist only in tests. Production code never imports this file (a test asserts it).
 */
import { createHmac } from 'node:crypto';
import { derivePseudonym, type ActorHmac, type ActorRef } from '../../../src/domain/enterprise/actorRef';
import type { InstallActorSecretProvider } from '../../../src/infra/enterprise/actors';

export const syntheticHmac = (secret: string): ActorHmac => ({ hmacSha256Hex: (m) => createHmac('sha256', secret).update(m, 'utf8').digest('hex') });
export const syntheticInstallSecret = (secret: string): InstallActorSecretProvider => ({ actorHmac: () => syntheticHmac(secret) });
export const syntheticActor = (account: string, secret = 'synthetic-install-secret-A'): ActorRef => derivePseudonym(account, syntheticHmac(secret));

export const SYN_ADMIN = 'SYN_admin_0001';
export const SYN_OTHER_ADMIN = 'SYN_admin_0002';
export const SYN_NON_ADMIN = 'SYN_user_0003';
