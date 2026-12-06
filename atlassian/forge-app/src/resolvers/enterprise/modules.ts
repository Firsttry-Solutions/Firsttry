/**
 * The list of enterprise resolver modules registered by src/gadget-resolver.ts. INITIALLY EMPTY: registering nothing keeps the shipped bundle behaviour identical
 * (a test asserts it). Each integration builder adds exactly one import and one array entry here; no other shared file changes.
 */
import type { EnterpriseResolverModule } from './registry';

export const ENTERPRISE_MODULES: readonly EnterpriseResolverModule[] = Object.freeze([]);
