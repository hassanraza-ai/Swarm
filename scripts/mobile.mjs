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
  edit(main + '/AndroidManifest.xml', xml => {
    if (xml.includes('android:scheme="swarmhq"')) return xml;
    if (!xml.includes('</activity>')) throw new Error('Missing Android activity');
    return xml.replace('</activity>', `    <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="swarmhq" android:host="task" />
            </intent-filter>
        </activity>`);
  });
  edit(main + '/res/values/styles.xml', xml => xml.replace('@drawable/splash', '#162421'));
} else {
  edit(app + '/Info.plist', plist => {
    if (plist.includes('<string>swarmhq</string>')) return plist;
    if (plist.includes('<key>CFBundleURLTypes</key>') || !plist.includes('<dict>')) {
      throw new Error('Check iOS URL types before adding the task link scheme');
    }
    return plist.replace('<dict>', `<dict>
    <key>CFBundleURLTypes</key>
    <array><dict>
      <key>CFBundleURLName</key><string>ai.hassanraza.swarmhq.task</string>
      <key>CFBundleURLSchemes</key><array><string>swarmhq</string></array>
    </dict></array>`);
  });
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
