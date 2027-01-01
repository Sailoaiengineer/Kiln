// Order matters: auth and projects first (others reference their tables), sync before run/scene (they read docs).
import auth from './auth/index.js';
import projects from './projects/index.js';
import sync from './sync/index.js';
import history from './history/index.js';
import ai from './ai/index.js';
import run from './run/index.js';
import chat from './chat/index.js';
import scene from './scene/index.js';
import github from './github/index.js';
import extensions from './extensions/index.js';
import exthost from './exthost/index.js';
import folder from './folder/index.js';
import notebook from './notebook/index.js';
import debug from './debug/index.js';
export const modules = [auth, projects, sync, history, ai, run, chat, scene, github, extensions, folder, notebook, debug, exthost];
