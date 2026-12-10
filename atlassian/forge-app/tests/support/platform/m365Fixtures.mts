/**
 * WS6 FAKE Microsoft 365 licence fixtures (XP22 rank 3): subscribedSkus JSON, getOffice365ActiveUserDetail CSV (BOM, CRLF, quoted comma, deleted row, blank and invalid dates) and users with assignedLicenses.
 * Shapes follow priv/xplat/microsoft_365_feasibility.md (recorded as verified in an earlier session; learn.microsoft.com not reachable now, so NOT re-fetched). All GUIDs, names and UPNs are invented;
 * SKU part numbers are real public names but quantities are invented. No price exists anywhere in these fixtures.
 */
export const TENANT = 'fake-tenant';
export const SENTINELS = ['alice.fake@example.invalid', 'Alice, Fake', 'bob.fake@example.invalid', 'Bob Fake'];
export const SKU = { E3: 'c7df2760-2c81-4ef7-b578-5b5392b571df', E5: '06ebc4ee-1bb5-47dd-8120-11324bc54e06', FREE: 'f30db892-07e9-47e9-837c-80727f46fd3d', SUSP: '11111111-2222-4333-8444-555555555555', OVER: '66666666-7777-4888-8999-aaaaaaaaaaaa' };
const sku = (skuId: string, part: string, status: string, enabled: number, consumed: number) => ({ capabilityStatus: status, consumedUnits: consumed, id: `48a80680-7326-48cc-bde7-a4a0f5ba3fa7_${skuId}`, prepaidUnits: { enabled, suspended: 0, warning: 0 }, servicePlans: [{ servicePlanId: 'x', servicePlanName: 'EXCHANGE_S_ENTERPRISE', provisioningStatus: 'Success', appliesTo: 'User' }], skuId, skuPartNumber: part, appliesTo: 'User' });
export const SUBSCRIBED_SKUS = { '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#subscribedSkus', value: [sku(SKU.E3, 'ENTERPRISEPACK', 'Enabled', 10, 5), sku(SKU.E5, 'SPE_E5', 'Enabled', 4, 3), sku(SKU.FREE, 'FLOW_FREE', 'Enabled', 10000, 3), sku(SKU.SUSP, 'SPE_E3', 'Suspended', 20, 20), sku(SKU.OVER, 'O365_BUSINESS_PREMIUM', 'Enabled', 2, 3)] };
const g = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const lic = (...ids: string[]) => ids.map((skuId) => ({ disabledPlans: [], skuId }));
export const USERS = { value: [
  { id: g(1), userPrincipalName: 'alice.fake@example.invalid', assignedLicenses: lic(SKU.E3) },
  { id: g(2), userPrincipalName: 'bob.fake@example.invalid', assignedLicenses: lic(SKU.E3) },
  { id: g(3), userPrincipalName: 'carol.fake@example.invalid', assignedLicenses: lic(SKU.E3) },
  { id: g(4), userPrincipalName: 'dave.fake@example.invalid', assignedLicenses: lic(SKU.E5) },
  { id: g(5), userPrincipalName: 'erin.fake@example.invalid', assignedLicenses: lic(SKU.E5) },
  { id: g(6), userPrincipalName: 'frank.fake@example.invalid', assignedLicenses: lic(SKU.E5) },
  { id: g(7), userPrincipalName: 'gina.fake@example.invalid', assignedLicenses: lic(SKU.E3) }] };
const H = 'Report Refresh Date,User Principal Name,Display Name,Is Deleted,Deleted Date,Has Exchange License,Has OneDrive License,Has SharePoint License,Has Skype For Business License,Has Yammer License,Has Teams License,Exchange Last Activity Date,OneDrive Last Activity Date,SharePoint Last Activity Date,Skype For Business Last Activity Date,Yammer Last Activity Date,Teams Last Activity Date,Exchange License Assign Date,OneDrive License Assign Date,SharePoint License Assign Date,Skype For Business License Assign Date,Yammer License Assign Date,Teams License Assign Date,Assigned Products';
const row = (upn: string, name: string, del: string, ex: string, od: string, tm: string) => `2026-12-09,${upn},${name},${del},,TRUE,TRUE,TRUE,FALSE,FALSE,TRUE,${ex},${od},,,,${tm},2024-01-01,2024-01-01,2024-01-01,,,2024-01-01,"MICROSOFT 365 E3"`;
/** alice active (Teams 2026-12-05); bob last 2026-07-01; carol blank (no activity in window); dave 2026-09-01; erin deleted; frank active; hank not in users list; invalid-date row. gina has no row. */
export const ACTIVE_USER_CSV = '﻿' + [H,
  row('alice.fake@example.invalid', '"Alice, Fake"', 'False', '2026-11-01', '', '2026-12-05'),
  row('bob.fake@example.invalid', 'Bob Fake', 'False', '2026-07-01', '2026-06-30', ''),
  row('carol.fake@example.invalid', 'Carol Fake', 'False', '', '', ''),
  row('dave.fake@example.invalid', 'Dave Fake', 'False', '2026-09-01', '', ''),
  row('erin.fake@example.invalid', 'Erin Fake', 'True', '', '', ''),
  row('frank.fake@example.invalid', 'Frank Fake', 'False', '2026-12-01', '', ''),
  row('hank.fake@example.invalid', 'Hank Fake', 'False', '', '', ''),
  row('ivy.fake@example.invalid', 'Ivy Fake', 'False', '2026-13-45', '', '')].join('\r\n') + '\r\n';
