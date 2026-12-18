import { COLLECTION_POLICY } from '../../../../../src/domain/enterprise/collection/policy';
import { isTerminalState } from '../../../../../src/domain/enterprise/collection/jobModel';
export { COLLECTION_POLICY };
export const isTerminalForList = (s: Parameters<typeof isTerminalState>[0]): boolean => isTerminalState(s);
