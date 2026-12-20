// Modules the in-app server does not use (run sandbox, http server). Anything that reaches them fails loudly.
const no = (name) => () => { throw new Error(name + ' is not available in the Kiln app'); };
export const spawn = no('child_process'), spawnSync = no('child_process'), execFile = no('child_process'), exec = no('child_process');
export const homedir = () => '/home', tmpdir = () => '/tmp', platform = () => 'browser', cpus = () => [];
export const createServer = no('http');
export class StringDecoder { write(b) { return new TextDecoder().decode(b); } end() { return ''; } }
export const performance = globalThis.performance;
export default { spawn, spawnSync, execFile, exec, homedir, tmpdir, platform, cpus, createServer };
