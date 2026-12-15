from pathlib import Path
import hashlib, json, zipfile
root = Path(__file__).resolve().parents[1]
name = 'journal-metrics-1.2.0.xpi'
p = root / name
assert hashlib.sha256(p.read_bytes()).hexdigest() == (root/'SHA256SUMS').read_text().split()[0], 'Release hash mismatch'
with zipfile.ZipFile(p) as z:
    assert z.testzip() is None
    for manifest, folder in [('data-manifest.json', 'data'), ('runtime-manifest.json', 'python')]:
        for key, value in json.loads(z.read(manifest))['files'].items():
            filename = value['name'] if isinstance(value, dict) else key
            digest = value['sha256'] if isinstance(value, dict) else value
            assert hashlib.sha256(z.read(folder+'/'+filename)).hexdigest() == digest
    for f in (root/'src').rglob('*'):
        if f.is_file() and '__pycache__' not in f.parts:
            assert z.read(f.relative_to(root/'src').as_posix()) == f.read_bytes(), str(f)
print('Release hash, resource manifests and source parity: PASS')
