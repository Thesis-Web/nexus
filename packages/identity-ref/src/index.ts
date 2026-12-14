/**
 * @nexus/identity-ref — Layer 6 barrel export
 * Reference Identity Adapter — implements identity-provider interface from contracts.
 * Imports from @nexus/contracts (Layer 2) ONLY.
 *
 * "Reference Identity Adapter — starter only.
 *  Not for production deployments with enterprise IAM or RBAC in place."
 */
export { ReferenceIdentityAdapter } from './identity-provider.js';
export {
  InMemoryActorStore,
  type ReferenceActorStore,
  type ReferenceActorRecord,
} from './actor-store.js';
export { InMemoryPrincipalStore, type ReferencePrincipalStore } from './principal-store.js';
export { ApiKeyAuthProvider, apiKeyDigest, type ReferenceAuthProvider } from './auth/api-key.js';
export {
  ISSUED_KEY_PREFIX,
  ReferenceCredentialIssuer,
  type FileKeyHolders,
  type ReferenceCredentialIssuerOptions,
} from './auth/credential-issuer.js';
export { JwtAuthProvider } from './auth/jwt.js';
export { CompositeAuthProvider } from './auth/composite.js';
