import { copyPackage, verifyBackup } from '../dist/server/recovery.js';

const [action, source, destination, ...extra] = process.argv.slice(2);
try {
  if (!source || extra.length ||
      !(action === 'verify' && !destination || ['backup', 'restore'].includes(action) && destination)) {
    throw new Error('Usage: node scripts/recovery.mjs backup|restore SOURCE NEW_FOLDER  or  verify BACKUP');
  }
  const result = action === 'verify' ? await verifyBackup(source) : await copyPackage(action, source, destination);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('Recovery failed.', error.message);
  process.exitCode = 1;
}
