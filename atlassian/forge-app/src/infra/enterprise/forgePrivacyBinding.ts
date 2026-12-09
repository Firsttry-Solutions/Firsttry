/** The single Forge import of the personal-data reporting (R76 PRIV4, candidate, default OFF): `privacy.reportPersonalData` of @forge/api (needs the manifest scope `report:personal-data`). */
import { privacy } from '@forge/api';
import type { PrivacyHelper } from './privacyReporting';

export const forgePrivacyHelper: PrivacyHelper = (accounts) => privacy.reportPersonalData(accounts);
