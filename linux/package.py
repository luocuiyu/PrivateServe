"""Build native amd64 packages from pinned upstream artifacts. Run from repo root."""
import argparse
import hashlib
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

ASSETS = {
    'bohr.tgz': ('https://registry.npmjs.org/@dptech-corp/bohr-cli-linux-amd64/-/bohr-cli-linux-amd64-3.1.0.tgz',
                 'a429c0b2dcc16098e0a3bee28e3d6e43e874524522a0f6daf488a58e93307b76'),
    'electron.zip': ('https://github.com/electron/electron/releases/download/v43.8.13/electron-v43.8.13-linux-x64.zip',
                     'eeffe4c07910744a3548adf718e54a8275c067c66d734901788967466830ad11')
}


def verified(name, cache):
    url, digest = ASSETS[name]
    path = cache / name
    if not path.is_file():
        cache.mkdir(exist_ok=True, parents=True)
        temp = path.with_suffix('.part')
        subprocess.run(['curl', '-fL', '--retry', '3', '-o', str(temp), url], check=True)
        temp.replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected SHA-256 for {path}')
    return path


def build(target, cache, output, panel=None):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        shutil.copyfile(verified('bohr.tgz', cache), root / 'bohr.tgz')
        if target == 'desktop':
            with zipfile.ZipFile(verified('electron.zip', cache)) as archive:
                archive.extractall(root / 'electron')
            if panel is None:
                subprocess.run(['docker', 'build', '--platform', 'linux/amd64',
                                '-f', 'linux/panel/Dockerfile',
                                '--output', 'type=local,dest=' + root.as_posix(), '.'], check=True)
            else:
                shutil.copyfile(panel, root / 'cc-panel')
            plugin = Path('node_modules/magpie-krowork')
            for name in ['index.mjs', 'lib/gateway.mjs', 'lib/keycloak.mjs', 'package.json', 'LICENSE']:
                out = root / 'magpie' / name
                out.parent.mkdir(exist_ok=True, parents=True)
                shutil.copyfile(plugin / name, out)
        subprocess.run(['docker', 'build', '--platform', 'linux/amd64', '-f', 'linux/Dockerfile',
                        '--build-context', 'psassets=' + root.as_posix(), '--target', target,
                        '--output', 'type=local,dest=' + output, '.'], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('edition', choices=['desktop', 'server', 'both'], default='both', nargs='?')
    parser.add_argument('--cache', type=Path, default=Path('linux/dist/cache'))
    parser.add_argument('--output', default='linux/dist')
    parser.add_argument('--panel', type=Path, help='Trusted cc-panel built from linux/panel/Dockerfile')
    args = parser.parse_args()
    if args.edition != 'desktop':
        build('deb', args.cache, args.output)
    if args.edition != 'server':
        build('desktop', args.cache, args.output, args.panel)
