/**
 * R76 build-time switch for the Forge License API fallback. OFF in every production build: the production manifest has no `app.licensing.enabled`, so the License API self-query is not
 * available there and the adapter must not exist. It can be turned on ONLY by a dedicated non-production candidate commit (owner approval, together with the non-production manifest
 * variant `manifest.nonprod-licence.yml` selected through the release guard's `--manifest` option). There is deliberately NO environment variable, storage flag, request value or
 * context field that can switch it (tests pin this): the only way to change it is a reviewed source change bound to an exact SHA.
 */
export const LICENCE_FALLBACK_BUILD: Readonly<{ readonly enabled: boolean }> = Object.freeze({ enabled: false });
