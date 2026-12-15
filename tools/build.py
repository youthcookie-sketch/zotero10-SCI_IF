from pathlib import Path
import argparse, hashlib, json, zipfile
root = Path(__file__).resolve().parents[1]
p = argparse.ArgumentParser(); p.add_argument('--output', required=True); args = p.parse_args()
target = Path(args.output).resolve(); original = root/'journal-metrics-1.2.0.xpi'
if target == original.resolve() or target.exists():
    raise SystemExit('Refusing to overwrite an existing package')
files = {f.relative_to(root/'src').as_posix(): f.read_bytes() for f in (root/'src').rglob('*') if f.is_file() and '__pycache__' not in f.parts}
with zipfile.ZipFile(original) as z:
    for key, entry in json.loads(files['data-manifest.json'])['files'].items():
        name = 'data/'+entry['name']; data = z.read(name)
        assert hashlib.sha256(data).hexdigest() == entry['sha256']
        files[name] = data
hashes = {Path(n).name: hashlib.sha256(v).hexdigest() for n,v in files.items() if n.startswith('python/') and n.endswith('.py')}
files['runtime-manifest.json'] = json.dumps({'build':hashlib.sha256(json.dumps(hashes,sort_keys=True).encode()).hexdigest()[:16], 'files': hashes},indent=2).encode()
target.parent.mkdir(parents=True,exist_ok=True)
with zipfile.ZipFile(target,'x',zipfile.ZIP_DEFLATED) as z:
    for name,data in sorted(files.items()):
        info = zipfile.ZipInfo(name, (2026,1,1,0,0,0)); info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info,data)
print(target)
