const { spawnSync } = require('node:child_process');
const { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { build } = require('electron-builder');

async function main() {
  const root = resolve(__dirname, '..');
  const staging = join(__dirname, '.app');
  const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const { devDependencies } = require('./package.json');

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(join(staging, 'desktop'), { recursive: true });
  cpSync(join(root, 'dist'), join(staging, 'dist'), { recursive: true });
  for (const asset of ['main.cjs', 'backend.cjs', 'company.cjs', 'company.html', 'company-preload.cjs', 'icon.png']) {
    cpSync(join(__dirname, asset), join(staging, 'desktop', asset));
  }
  cpSync(join(root, 'package-lock.json'), join(staging, 'package-lock.json'));
  writeFileSync(join(staging, 'package.json'), JSON.stringify({
    ...source, main: 'desktop/main.cjs',
    desktopName: 'io.github.hassanraza-ai.swarm.desktop',
    description: 'Local workspace for coding agents and portable Swarm projects',
    homepage: 'https://github.com/hassanraza-ai/Swarm',
    repository: { type: 'git', url: 'https://github.com/hassanraza-ai/Swarm.git' },
    author: { name: 'Swarm contributors', email: 'hassanraza-ai@users.noreply.github.com' },
  }, null, 2));

  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run npm --prefix desktop run package');
  const install = spawnSync(process.execPath, [npm, 'ci', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: staging, stdio: 'inherit',
  });
  if (install.error || install.status !== 0) throw install.error ?? new Error('Could not install Swarm runtime dependencies');

  await build({
    projectDir: __dirname, publish: 'never',
    config: {
      appId: 'io.github.hassanraza-ai.swarm',
      productName: 'Swarm',
      electronVersion: devDependencies.electron,
      asar: false,
      npmRebuild: false,
      artifactName: 'Swarm-${version}-${os}-${arch}.${ext}',
      directories: { app: staging, output: join(root, 'artifacts'), buildResources: __dirname },
      files: ['dist/**/*', 'desktop/**/*', 'package.json'],
      icon: join(__dirname, 'icon.png'),
      linux: { target: 'deb', category: 'Development', executableName: 'swarm', syncDesktopName: true },
      win: { target: 'nsis' },
      mac: {
        target: 'zip', identity: null, category: 'public.app-category.developer-tools',
        fileAssociations: [{ ext: 'swarm', name: 'Swarm Project', role: 'Editor', isPackage: true }],
      },
    },
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
