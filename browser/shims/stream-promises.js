import { files } from './fs.js';
// pipeline(createReadStream(f), res): the only use is sending a stored asset.
export async function pipeline(src, dest) { dest.end(files.get(src.__file)); }
export default { pipeline };
