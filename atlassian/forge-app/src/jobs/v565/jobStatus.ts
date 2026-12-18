import { kvs } from "@forge/kvs";
import { JOB_FAILURE_EXPORT_PREFIX, JOB_META_PREFIX, JOB_STATUS_PREFIX, JobStatus, V565_SCHEMA_VERSION, nowUtcIso } from "../../v565/constants";

// AUDIT-ALLOWLIST FT-ALW-05-047
export async function setJobStatus(jobId: string, status: JobStatus) {
  await kvs.set(JOB_STATUS_PREFIX + jobId, { schemaVersion: V565_SCHEMA_VERSION, status, updatedAtUtc: nowUtcIso() });
}
export async function getJobStatus(jobId: string): Promise<JobStatus | "MISSING"> {
  const v = (await kvs.get(JOB_STATUS_PREFIX + jobId)) as any;
  if (!v || typeof v.status !== "string") return "MISSING";
  return v.status as JobStatus;
}
// AUDIT-ALLOWLIST FT-ALW-05-048
export async function setJobFailureExport(jobId: string, failureExport: any) {
  await kvs.set(JOB_FAILURE_EXPORT_PREFIX + jobId, failureExport);
}
export async function getJobFailureExport(jobId: string): Promise<any | null> {
  return ((await kvs.get(JOB_FAILURE_EXPORT_PREFIX + jobId)) as any) || null;
}

export type JobMeta = {
  schemaVersion: string;
  jobId: string;
  executionContext: "APP" | "USER";
  trigger: "SCHEDULED" | "CATCH_UP_APP" | "MANUAL_UI";
  createdAtUtc: string;
};

// AUDIT-ALLOWLIST FT-ALW-05-049
export async function setJobMeta(meta: JobMeta) {
  await kvs.set(JOB_META_PREFIX + meta.jobId, meta);
}

export async function getJobMeta(jobId: string): Promise<JobMeta | null> {
  const v = (await kvs.get(JOB_META_PREFIX + jobId)) as any;
  if (!v || typeof v.jobId !== "string") return null;
  return v as JobMeta;
}
