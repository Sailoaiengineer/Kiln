// electron-builder afterPack: put the Kiln icon into Kiln.exe. Builds made on Linux skip electron-builder's own
// resource editing (it needs Wine), which left the default Electron icon on the exe, its taskbar button and shortcuts.
const { readFileSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');

exports.default = async function winIcon({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'win32') return;
  const exe = join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  if (!existsSync(exe)) return;
  const ResEdit = await import('resedit');
  const PE = await import('pe-library');
  const file = PE.NtExecutable.from(readFileSync(exe), { ignoreCert: true });
  const res = PE.NtExecutableResource.from(file);
  const ico = ResEdit.Data.IconFile.from(readFileSync(join(__dirname, '..', 'build', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const id = groups[0]?.id ?? 1, lang = groups[0]?.lang ?? 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map((i) => i.data));
  res.outputResource(file);
  writeFileSync(exe, Buffer.from(file.generate()));
};
