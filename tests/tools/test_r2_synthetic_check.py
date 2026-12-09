import importlib.util
import json
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "r2_synthetic_check", Path(__file__).resolve().parents[2] / "tools" / "r2_synthetic_check.py"
)
m = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(m)


def test_local_roundtrip_and_cleanup(tmp_path):
    # subprocess: the repo-wide conftest neutralises os.unlink in-process
    import subprocess
    import sys

    r = subprocess.run(
        [sys.executable, str(Path(m.__file__)), "--local-dir", str(tmp_path), "--cleanup"],
        capture_output=True, text=True, check=True,
    )
    out = json.loads(r.stdout)
    assert out["ok"] and out["cleanup"]
    assert not list(tmp_path.rglob("*.json"))


def test_local_keeps_object_without_cleanup(tmp_path):
    assert m.main(["--local-dir", str(tmp_path)]) == 0
    assert len(list((tmp_path / "benchmarks" / "_synthetic").glob("*.json"))) == 1


def test_s3_mode_reports_missing_env_names_only(monkeypatch):
    import pytest

    pytest.importorskip("boto3")
    for n in ("S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT_URL", "S3_BUCKET_NAME"):
        monkeypatch.delenv(n, raising=False)
    with pytest.raises(SystemExit) as e:
        m.S3Backend()
    assert "S3_ACCESS_KEY_ID" in str(e.value)
