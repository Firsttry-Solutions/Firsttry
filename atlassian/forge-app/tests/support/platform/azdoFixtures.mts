/**
 * R77 FAKE Azure DevOps REST fixtures. Response SHAPES follow the official REST reference (security namespaces, access control lists with acesDictionary and
 * extendedInfo, graph groups/users/memberships, identities, audit log query with continuationToken/hasMore, projects with continuation header).
 * Provenance: R77 re-verification 2026-12-09, official learn.microsoft.com REST 7.1 pages (URLs and per-field status in docs/enterprise/XPLAT_VERIFIED_CONTRACTS_R77.md).
 * VERIFIED shapes: projects list, security namespaces query (writePermission/readPermission singular), ACL query (acesDictionary keyed by identity descriptor, extendedInfo.effectiveAllow only),
 * graph groups/memberships, identities (subjectDescriptor, properties.SchemaClassName, NO isContainer), audit log (value.decoratedAuditLogEntries, +00:00 7-digit timestamps, hasMore).
 * UNVERIFIED: Project-namespace action names and bits, project ACL token format, x-ms-continuationtoken header name. Every value is invented: organisation, GUIDs, descriptors, names, e-mail addresses.
 * Sentinel personal data (names and e-mail addresses) is included on purpose so tests can prove it never reaches the output.
 */
import type { ReadTransport, TransportRequest, TransportResponse } from '../../../src/domain/platform/contracts';

export const ORG = 'fake-org';
export const SENTINELS = ['Fake User One', 'fake.user.one@example.invalid', 'Fake User Two', 'fake.user.two@example.invalid', 'Alpha Admin Person'];
export const P1 = '11111111-1111-4111-8111-111111111111';
export const P2 = '22222222-2222-4222-8222-222222222222';
export const NS_PROJECT = '52d39943-cb85-4d7f-8fa8-c6baac873819';
export const NS_GIT = '2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87';
const ACTIONS = [['GENERIC_READ', 1], ['GENERIC_WRITE', 2], ['DELETE', 4], ['PUBLISH_TEST_RESULTS', 8], ['ADMINISTER_BUILD', 16], ['START_BUILD', 32], ['RENAME', 65536], ['MANAGE_PROPERTIES', 131072], ['UPDATE_VISIBILITY', 4194304], ['CHANGE_PROCESS', 8388608]] as const;
export const GRP = { contributors1: 'vssgp.Y29udHJpYnV0b3JzLTE', admins1: 'vssgp.YWRtaW5zLTE', readers2: 'vssgp.cmVhZGVycy0y' };
export const USR = { u1: 'aad.ZmFrZS11c2VyLTE', u2: 'aad.ZmFrZS11c2VyLTI' };
const ID = { contributors1: 'Microsoft.TeamFoundation.Identity;S-1-9-1000000001-1', admins1: 'Microsoft.TeamFoundation.Identity;S-1-9-1000000001-2', readers2: 'Microsoft.TeamFoundation.Identity;S-1-9-1000000001-3', u1: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;00000000-0000-0000-0000-000000000001\\fake.user.one@example.invalid', u2: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;00000000-0000-0000-0000-000000000001\\fake.user.two@example.invalid' };

/** VERIFIED shape: extendedInfo carries effectiveAllow only in the official sample; inherited bits are not documented there. */
const ace = (descriptor: string, allow: number, deny: number) => ({ descriptor, allow, deny, extendedInfo: { effectiveAllow: allow } });
const acl = (token: string, aces: Record<string, unknown>) => ({ inheritPermissions: true, token, acesDictionary: aces });

export const ok = (body: unknown, extra: Partial<TransportResponse> = {}): TransportResponse => ({ status: 200, body, ...extra });

export function baseRouter(req: TransportRequest): TransportResponse | undefined {
  const d = req.dataset;
  if (d === 'projects') return ok({ count: 2, value: [{ id: P1, name: 'Alpha', description: 'Alpha Admin Person owns this', url: `https://dev.azure.com/${ORG}/_apis/projects/${P1}`, state: 'wellFormed' }, { id: P2, name: 'Beta', url: `https://dev.azure.com/${ORG}/_apis/projects/${P2}`, state: 'wellFormed' }] });
  if (d === 'namespaces') return ok({ count: 2, value: [
    { namespaceId: NS_PROJECT, name: 'Project', displayName: 'Project', separatorValue: ':', elementLength: -1, writePermission: 2, readPermission: 1, dataspaceCategory: 'Default', actions: ACTIONS.map(([name, bit]) => ({ bit, name, displayName: name, namespaceId: NS_PROJECT })), structureValue: 1, extensionType: null, isRemotable: true, useTokenTranslator: true, systemBitMask: 0 },
    { namespaceId: NS_GIT, name: 'Git Repositories', displayName: 'Git Repositories', separatorValue: '/', elementLength: -1, writePermission: 0, readPermission: 2, dataspaceCategory: 'Git', actions: [{ bit: 256, name: 'CreateRepository', displayName: 'Create repository', namespaceId: NS_GIT }, { bit: 8192, name: 'ManagePermissions', displayName: 'Manage permissions', namespaceId: NS_GIT }], structureValue: 1, extensionType: null, isRemotable: true, useTokenTranslator: true, systemBitMask: 0 }] });
  if (d === 'groups') return ok({ count: 3, value: [
    { subjectKind: 'group', description: 'Members can contribute', domain: `vstfs:///Classification/TeamProject/${P1}`, principalName: '[Alpha]\\Contributors', mailAddress: null, origin: 'vsts', originId: 'a1', displayName: 'Contributors', url: `https://vssps.dev.azure.com/${ORG}/_apis/Graph/Groups/${GRP.contributors1}`, descriptor: GRP.contributors1 },
    { subjectKind: 'group', domain: `vstfs:///Classification/TeamProject/${P1}`, principalName: '[Alpha]\\Project Administrators', origin: 'vsts', originId: 'a2', displayName: 'Project Administrators', descriptor: GRP.admins1 },
    { subjectKind: 'group', domain: `vstfs:///Classification/TeamProject/${P2}`, principalName: '[Beta]\\Readers', origin: 'vsts', originId: 'b1', displayName: 'Readers', descriptor: GRP.readers2 }] });
  if (d === 'users') return ok({ count: 2, value: [
    { subjectKind: 'user', directoryAlias: 'fake.user.one', domain: '00000000-0000-0000-0000-000000000001', principalName: 'fake.user.one@example.invalid', mailAddress: 'fake.user.one@example.invalid', origin: 'aad', originId: 'o1', displayName: 'Fake User One', descriptor: USR.u1, metaType: 'member' },
    { subjectKind: 'user', directoryAlias: 'fake.user.two', domain: '00000000-0000-0000-0000-000000000001', principalName: 'fake.user.two@example.invalid', mailAddress: 'fake.user.two@example.invalid', origin: 'aad', originId: 'o2', displayName: 'Fake User Two', descriptor: USR.u2, metaType: 'member' }] });
  if (d === `memberships:${GRP.contributors1}`) return ok({ count: 2, value: [{ containerDescriptor: GRP.contributors1, memberDescriptor: USR.u1 }, { containerDescriptor: GRP.contributors1, memberDescriptor: USR.u2 }] });
  if (d === `memberships:${GRP.admins1}`) return ok({ count: 1, value: [{ containerDescriptor: GRP.admins1, memberDescriptor: USR.u1 }] });
  if (d.startsWith('memberships:')) return ok({ count: 0, value: [] });
  if (d === `acl:Project:${P1}`) return ok({ count: 1, value: [acl(`$PROJECT:vstfs:///Classification/TeamProject/${P1}`, { [ID.contributors1]: ace(ID.contributors1, 3, 0), [ID.admins1]: ace(ID.admins1, 1 | 2 | 4 | 65536 | 4194304, 0), [ID.u1]: ace(ID.u1, 1, 4) })] });
  if (d === `acl:Project:${P2}`) return ok({ count: 1, value: [acl(`$PROJECT:vstfs:///Classification/TeamProject/${P2}`, { [ID.readers2]: ace(ID.readers2, 1, 0), [ID.u2]: ace(ID.u2, 1 | 4, 0) })] });
  if (d.startsWith('acl:Git Repositories:')) return ok({ count: 0, value: [] });
  if (d.startsWith('identities:')) {
    const all = [{ id: 'i1', descriptor: ID.contributors1, subjectDescriptor: GRP.contributors1, providerDisplayName: '[Alpha]\\Contributors', isActive: true, members: [], memberOf: [], memberIds: [], properties: { SchemaClassName: { $type: 'System.String', $value: 'Group' } }, resourceVersion: 2, metaTypeId: 255 }, { id: 'i2', descriptor: ID.admins1, subjectDescriptor: GRP.admins1, providerDisplayName: '[Alpha]\\Project Administrators', isActive: true, members: [], memberOf: [], memberIds: [], properties: { SchemaClassName: { $type: 'System.String', $value: 'Group' } }, resourceVersion: 2, metaTypeId: 255 }, { id: 'i3', descriptor: ID.readers2, subjectDescriptor: GRP.readers2, providerDisplayName: '[Beta]\\Readers', isActive: true, members: [], memberOf: [], memberIds: [], properties: { SchemaClassName: { $type: 'System.String', $value: 'Group' } }, resourceVersion: 2, metaTypeId: 255 }, { id: 'i4', descriptor: ID.u1, subjectDescriptor: USR.u1, providerDisplayName: 'Fake User One', customDisplayName: 'Alpha Admin Person', isActive: true, members: [], memberOf: [], memberIds: [], properties: { SchemaClassName: { $type: 'System.String', $value: 'User' } }, resourceVersion: 2, metaTypeId: 255 }, { id: 'i5', descriptor: ID.u2, subjectDescriptor: USR.u2, providerDisplayName: 'Fake User Two', isActive: true, members: [], memberOf: [], memberIds: [], properties: { SchemaClassName: { $type: 'System.String', $value: 'User' } }, resourceVersion: 2, metaTypeId: 255 }];
    const asked = new Set(String(req.query?.descriptors ?? '').split(','));
    return ok({ count: asked.size, value: all.filter(x => asked.has(x.descriptor)) });
  }
  if (d === 'audit') {
    const page1 = req.continuation == null;
    // VERIFIED envelope: { value: { decoratedAuditLogEntries, continuationToken, hasMore } }; the last page still carries a continuationToken with hasMore=false.
    return ok(page1
      ? { value: { decoratedAuditLogEntries: [
        { id: '2518505060978539161;00000064-0000-8888-8000-000000000000;86fbe369', correlationId: 'c1', activityId: 'x1', actorCUID: '00000000-0000-0000-0000-0000000000c1', actorUserId: 'u-1', authenticationMechanism: 'FedAuth', timestamp: '2026-12-02T09:15:42.1460838+00:00', scopeType: 'organization', scopeDisplayName: `${ORG} (Organization)`, scopeId: 's1', ipAddress: '203.0.113.7', userAgent: 'ua', actionId: 'Security.ModifyPermission', data: { SubjectDisplayName: 'Fake User Two', Token: 'tok' }, details: 'Fake User One changed permissions for fake.user.two@example.invalid', area: 'Security', category: 'modify', categoryDisplayName: 'Modify', actorDisplayName: 'Fake User One', actorImageUrl: null },
        { id: '2518505063644965580;00000002-0000-8888-8000-000000000000;198b13cf', actorCUID: '00000000-0000-0000-0000-0000000000c1', actorUserId: 'u-1', timestamp: '2026-12-03T10:00:00+00:00', scopeType: 'project', projectId: P1, actionId: 'Group.UpdateGroupMembership.Add', category: 'modify', area: 'Group' }], continuationToken: 'ct-1', hasMore: true } }
      : { value: { decoratedAuditLogEntries: [{ id: 'a-0003', actorUserId: 'u-2', timestamp: '2026-12-04T10:00:00.000Z', scopeType: 'organization', actionId: 'Licensing.LicenseChanged', category: 'modify', area: 'Licensing' }, { timestamp: 'not-a-date', actionId: 'Broken' }], continuationToken: 'ct-2', hasMore: false } });
  }
  return undefined;
}

export interface FakeAzdo extends ReadTransport { calls: TransportRequest[] }
/** `override` runs first and may return a response (or throw) to inject faults; otherwise the base router answers. */
export function fakeAzdo(override?: (req: TransportRequest) => TransportResponse | undefined): FakeAzdo {
  const calls: TransportRequest[] = [];
  return { calls, async get(req) { calls.push(req); const o = override?.(req); if (o) return o; const r = baseRouter(req); if (!r) return { status: 404, body: { message: 'not found' } }; return r; } };
}
