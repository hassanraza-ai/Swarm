import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const platform = process.argv[2];
if (!['android', 'ios'].includes(platform)) throw new Error('Choose android or ios');
const cap = 'node_modules/@capacitor/cli/bin/capacitor';
execFileSync(process.execPath, [cap, existsSync(platform) ? 'sync' : 'add', platform], { stdio: 'inherit' });

const edit = (file, change) => writeFileSync(file, change(readFileSync(file, 'utf8')));
const app = platform === 'android' ? 'android/app/src/main/assets' : 'ios/App/App';
const csp = "default-src 'self'; connect-src https:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'none'";
edit(app + '/public/index.html', html => html.replace('<head>', '<head>\n    <meta http-equiv="Content-Security-Policy" content="' + csp + '">'));
if (platform === 'android') {
  const main = 'android/app/src/main';
  copyFileSync('public/swarm-512.png', main + '/res/drawable/swarm.png');
  edit(main + '/AndroidManifest.xml', xml => xml
    .replace('android:allowBackup="true"', 'android:allowBackup="false" android:usesCleartextTraffic="false"')
    .replace(/@mipmap\/ic_launcher(_round)?"/g, '@drawable/swarm"'));
  edit(main + '/res/values/styles.xml', xml => xml.replace('@drawable/splash', '#162421'));
} else {
  const assets = app + '/Assets.xcassets';
  const splash = assets + '/Splash.imageset';
  for (const image of JSON.parse(readFileSync(splash + '/Contents.json', 'utf8')).images) {
    copyFileSync('public/swarm-192.png', splash + '/' + image.filename);
  }
  edit(app + '/Base.lproj/LaunchScreen.storyboard', xml => xml.replace('scaleAspectFill', 'center'));
  if (process.platform === 'darwin') {
    execFileSync('sips', ['-z', '1024', '1024', 'public/swarm-512.png', '--out', assets + '/AppIcon.appiconset/AppIcon-512@2x.png']);
  }
}
