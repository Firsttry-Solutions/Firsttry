#!/usr/bin/env python3
"""Non-destructive connectivity + synthetic-object check for the benchmark bucket.

Backends
  --local-dir DIR   offline fixture backend (no network, no credentials)
  (default)         S3-compatible SigV4 via boto3 (Cloudflare R2), config from env

Env (S3 mode; values are never printed):
  S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_ENDPOINT_URL, S3_BUCKET_NAME
  S3_PREFIX (default "benchmarks")

Safety: writes ONLY one synthetic object under "<prefix>/_synthetic/". It never
lists/reads outside that prefix, never deletes unless --cleanup is given, and
--cleanup only removes the object this run created.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import uuid
from pathlib import Path


class LocalBackend:
    def __init__(self, root: str) -> None:
        self.root = Path(root)

    def head_bucket(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)

    def put(self, key: str, body: bytes) -> None:
        p = self.root / key
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(body)

    def get(self, key: str) -> bytes:
        return (self.root / key).read_bytes()

    def list(self, prefix: str) -> list[str]:
        return sorted(str(p.relative_to(self.root)) for p in (self.root / prefix).rglob("*") if p.is_file())

    def delete(self, key: str) -> None:
        try:
            os.remove(self.root / key)
        except FileNotFoundError:
            pass


class S3Backend:
    def __init__(self) -> None:
        import boto3  # optional dependency

        need = ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT_URL", "S3_BUCKET_NAME"]
        missing = [n for n in need if not os.getenv(n)]
        if missing:
            raise SystemExit(f"missing env (names only): {', '.join(missing)}")
        self.bucket = os.environ["S3_BUCKET_NAME"]
        self.c = boto3.client(
            "s3",
            aws_access_key_id=os.environ["S3_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["S3_SECRET_ACCESS_KEY"],
            endpoint_url=os.environ["S3_ENDPOINT_URL"],
            region_name=os.getenv("S3_REGION", "auto"),
        )

    def head_bucket(self) -> None:
        self.c.head_bucket(Bucket=self.bucket)

    def put(self, key: str, body: bytes) -> None:
        self.c.put_object(Bucket=self.bucket, Key=key, Body=body, ContentType="application/json")

    def get(self, key: str) -> bytes:
        return self.c.get_object(Bucket=self.bucket, Key=key)["Body"].read()

    def list(self, prefix: str) -> list[str]:
        r = self.c.list_objects_v2(Bucket=self.bucket, Prefix=prefix, MaxKeys=100)
        return [o["Key"] for o in r.get("Contents", [])]

    def delete(self, key: str) -> None:
        self.c.delete_object(Bucket=self.bucket, Key=key)


def run(backend, prefix: str, cleanup: bool) -> dict:
    steps: list[dict] = []

    def step(name: str, fn):
        t = time.time()
        try:
            out = fn()
            steps.append({"step": name, "ok": True, "ms": round((time.time() - t) * 1000, 1)})
            return out
        except Exception as e:  # report class only; never echo config/credentials
            steps.append({"step": name, "ok": False, "error": type(e).__name__})
            return None

    payload = {"synthetic": True, "customer_data": False, "nonce": uuid.uuid4().hex}
    body = json.dumps(payload, sort_keys=True).encode()
    digest = hashlib.sha256(body).hexdigest()
    key = f"{prefix.rstrip('/')}/_synthetic/{digest[:16]}.json"

    step("head_bucket", backend.head_bucket)
    step("put_synthetic", lambda: backend.put(key, body))
    got = step("get_synthetic", lambda: backend.get(key))
    steps.append({"step": "sha256_roundtrip", "ok": got is not None and hashlib.sha256(got).hexdigest() == digest})
    listed = step("list_synthetic_prefix", lambda: backend.list(f"{prefix.rstrip('/')}/_synthetic/"))
    steps.append({"step": "key_visible_in_list", "ok": bool(listed) and key in listed})
    if cleanup:
        step("delete_own_synthetic", lambda: backend.delete(key))
    return {"ok": all(s["ok"] for s in steps), "key": key, "cleanup": cleanup, "steps": steps}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--local-dir", help="use offline fixture backend rooted here")
    ap.add_argument("--cleanup", action="store_true", help="delete the synthetic object this run created")
    a = ap.parse_args(argv)
    prefix = os.getenv("S3_PREFIX", "benchmarks")
    backend = LocalBackend(a.local_dir) if a.local_dir else S3Backend()
    res = run(backend, prefix, a.cleanup)
    print(json.dumps(res, indent=2))
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
