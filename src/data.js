// Fake data for the v1 prototype. Shapes mirror what the v2 services will return.
// Everything lives in memory and resets on reload.

export const me = 'riley';

export const users = {
  riley:  { id: 'riley',  name: 'Riley Moore',  role: 'Owner',  title: 'Tech Lead',          email: 'riley@kiln.dev',  color: '#F97316', online: true },
  alex:   { id: 'alex',   name: 'Alex Rivera',  role: 'Admin',  title: 'Frontend Engineer',  email: 'alex@kiln.dev',   color: '#A78BFA', online: true },
  jamie:  { id: 'jamie',  name: 'Jamie Park',   role: 'Editor', title: 'Backend Engineer',   email: 'jamie@kiln.dev',  color: '#34D399', online: true },
  taylor: { id: 'taylor', name: 'Taylor Kim',   role: 'Editor', title: '3D Artist',          email: 'taylor@kiln.dev', color: '#F472B6', online: true },
  morgan: { id: 'morgan', name: 'Morgan Lee',   role: 'Viewer', title: 'Product Manager',    email: 'morgan@kiln.dev', color: '#60A5FA', online: false },
};

export const projects = [
  { id: 'kiln-app',      icon: 'code-xml',   name: 'kiln-app',      desc: 'Real-time collaborative IDE for small game and 3D teams.', members: ['alex', 'jamie', 'taylor'], online: 3 },
  { id: 'ember-engine',  icon: 'box',        name: 'ember-engine',  desc: 'Tiny WebGL renderer and scene graph used by our games.',  members: ['taylor', 'alex'], online: 2 },
  { id: 'api-service',   icon: 'server',     name: 'api-service',   desc: 'Backend API, auth and realtime gateway for Kiln.',         members: ['jamie', 'morgan', 'alex'], online: 1 },
  { id: 'lantern-game',  icon: 'gamepad-2',  name: 'lantern-game',  desc: 'Cozy puzzle game prototype built on ember-engine.',        members: ['taylor', 'jamie'], online: 2 },
];

export const activity = [
  { who: 'alex',   time: '12:42 PM', text: 'Pushed 3 commits to kiln-app',              sub: 'fix: improve file explorer sync' },
  { who: 'taylor', time: '11:18 AM', text: 'Added lantern.glb to the asset library',     sub: 'in lantern-game' },
  { who: 'jamie',  time: '10:06 AM', text: 'Created branch feature/chat-typing',         sub: 'in kiln-app' },
  { who: 'alex',   time: '9:33 AM',  text: 'Asked the shared AI to refactor useWebSocket', sub: 'in api-service' },
  { who: 'morgan', time: '8:21 AM',  text: 'Reopened issue #42',                          sub: 'in lantern-game' },
];

export const teams = [
  { icon: 'users',    name: 'Frontend team', count: 5 },
  { icon: 'code-xml', name: 'Backend team',  count: 4 },
  { icon: 'shapes',   name: '3D and art',    count: 3 },
];

// File tree. type: dir | file. lang = Monaco language id.
export const tree = [
  { name: '.vscode', type: 'dir', children: [] },
  { name: 'public', type: 'dir', children: [] },
  { name: 'src', type: 'dir', open: true, children: [
    { name: 'components', type: 'dir', open: true, children: [
      { name: 'ChatPanel.tsx', type: 'file', path: 'src/components/ChatPanel.tsx' },
      { name: 'CodeEditor.tsx', type: 'file', path: 'src/components/CodeEditor.tsx' },
      { name: 'FileExplorer.tsx', type: 'file', path: 'src/components/FileExplorer.tsx' },
      { name: 'Header.tsx', type: 'file', path: 'src/components/Header.tsx' },
    ]},
    { name: 'hooks', type: 'dir', open: true, children: [
      { name: 'useCollaborators.ts', type: 'file', path: 'src/hooks/useCollaborators.ts' },
      { name: 'useWebSocket.ts', type: 'file', path: 'src/hooks/useWebSocket.ts' },
    ]},
    { name: 'lib', type: 'dir', children: [
      { name: 'api.ts', type: 'file', path: 'src/lib/api.ts' },
    ]},
    { name: 'scene', type: 'dir', open: true, children: [
      { name: 'lantern.glb', type: 'file', path: 'src/scene/lantern.glb', model: true },
      { name: 'physics.rs', type: 'file', path: 'src/scene/physics.rs' },
    ]},
    { name: 'styles', type: 'dir', children: [
      { name: 'globals.css', type: 'file', path: 'src/styles/globals.css' },
    ]},
    { name: 'App.tsx', type: 'file', path: 'src/App.tsx' },
    { name: 'main.tsx', type: 'file', path: 'src/main.tsx' },
  ]},
  { name: 'tools', type: 'dir', children: [
    { name: 'bake_assets.py', type: 'file', path: 'tools/bake_assets.py' },
  ]},
  { name: '.gitignore', type: 'file', path: '.gitignore' },
  { name: 'package.json', type: 'file', path: 'package.json' },
  { name: 'README.md', type: 'file', path: 'README.md' },
];

export const files = {
  'src/App.tsx': `import { useState, useEffect } from 'react';
import { Routes, Route } from 'react-router-dom';
import { useCollaborators } from './hooks/useCollaborators';
import { FileExplorer } from './components/FileExplorer';
import { CodeEditor } from './components/CodeEditor';
import { ChatPanel } from './components/ChatPanel';
import { Header } from './components/Header';
import type { Collaborator } from './lib/api';

export default function App() {
  const [activeFile, setActiveFile] = useState<string>('src/App.tsx');
  const { collaborators, isConnected } = useCollaborators();
  const [projectName] = useState('Kiln Workspace');

  useEffect(() => {
    if (isConnected) {
      console.log('Connected to collaboration session');
    }
  }, [isConnected]);

  return (
    <div className="h-screen flex flex-col bg-app text-primary">
      <Header
        projectName={projectName}
        collaborators={collaborators}
        activeFile={activeFile}
      />
      <div className="flex-1 overflow-hidden">
        <div className="flex">
          <FileExplorer onOpen={setActiveFile} />
          <CodeEditor filePath={activeFile} />
          <ChatPanel />
        </div>
      </div>
    </div>
  );
}
`,
  'src/components/ChatPanel.tsx': `import { useState } from 'react';
import { useWebSocket } from '../hooks/useWebSocket';

type Message = { id: string; author: string; body: string; at: number };

export function ChatPanel() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const socket = useWebSocket('/chat');

  socket.on('message', (m: Message) => setMessages((prev) => [...prev, m]));

  function send() {
    if (!draft.trim()) return;
    socket.emit('message', { body: draft });
    setDraft('');
  }

  return (
    <aside className="w-80 border-l border-subtle flex flex-col">
      <ul className="flex-1 overflow-auto p-4 space-y-3">
        {messages.map((m) => (
          <li key={m.id}>
            <b>{m.author}</b> {m.body}
          </li>
        ))}
      </ul>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && send()}
        placeholder="Type a message..."
      />
    </aside>
  );
}
`,
  'src/components/CodeEditor.tsx': `import * as monaco from 'monaco-editor';
import { useEffect, useRef } from 'react';

export function CodeEditor({ filePath }: { filePath: string }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const editor = monaco.editor.create(host.current!, {
      language: 'typescript',
      theme: 'kiln-dark',
      fontFamily: 'JetBrains Mono',
      fontSize: 13,
      minimap: { enabled: false },
    });
    return () => editor.dispose();
  }, [filePath]);

  return <div ref={host} className="flex-1" />;
}
`,
  'src/components/FileExplorer.tsx': `import { useState } from 'react';
import { listFiles, type FileNode } from '../lib/api';

export function FileExplorer({ onOpen }: { onOpen: (path: string) => void }) {
  const [nodes] = useState<FileNode[]>(listFiles());
  return (
    <nav className="w-60 bg-panel">
      {nodes.map((n) => (
        <button key={n.path} onClick={() => onOpen(n.path)}>
          {n.name}
        </button>
      ))}
    </nav>
  );
}
`,
  'src/components/Header.tsx': `import type { Collaborator } from '../lib/api';

type Props = { projectName: string; collaborators: Collaborator[]; activeFile: string };

export function Header({ projectName, collaborators }: Props) {
  const online = collaborators.filter((c) => c.online).length;
  return (
    <header className="h-10 flex items-center px-3 border-b border-subtle">
      <span className="font-medium">{projectName}</span>
      <span className="ml-auto text-secondary">{online} collaborators online</span>
    </header>
  );
}
`,
  'src/hooks/useCollaborators.ts': `import { useEffect, useState } from 'react';
import { useWebSocket } from './useWebSocket';
import type { Collaborator } from '../lib/api';

export function useCollaborators() {
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const socket = useWebSocket('/presence');

  useEffect(() => {
    socket.on('presence', setCollaborators);
    return () => socket.off('presence', setCollaborators);
  }, [socket]);

  return { collaborators, isConnected: socket.connected };
}
`,
  'src/hooks/useWebSocket.ts': `const sockets = new Map<string, WebSocket>();

export function useWebSocket(path: string) {
  let ws = sockets.get(path);
  if (!ws) {
    ws = new WebSocket(\`wss://realtime.kiln.dev\${path}\`);
    sockets.set(path, ws);
  }
  const handlers = new Map<string, Set<Function>>();
  ws.onmessage = (e) => {
    const { type, data } = JSON.parse(e.data);
    handlers.get(type)?.forEach((fn) => fn(data));
  };
  return {
    connected: ws.readyState === WebSocket.OPEN,
    on: (t: string, fn: Function) => handlers.set(t, (handlers.get(t) ?? new Set()).add(fn)),
    off: (t: string, fn: Function) => handlers.get(t)?.delete(fn),
    emit: (type: string, data: unknown) => ws!.send(JSON.stringify({ type, data })),
  };
}
`,
  'src/lib/api.ts': `export type Collaborator = { id: string; name: string; color: string; online: boolean };
export type FileNode = { name: string; path: string; type: 'file' | 'dir' };

export function listFiles(): FileNode[] {
  return [
    { name: 'App.tsx', path: 'src/App.tsx', type: 'file' },
    { name: 'main.tsx', path: 'src/main.tsx', type: 'file' },
  ];
}
`,
  'src/scene/physics.rs': `use glam::Vec3;

/// Simple semi-implicit Euler step for lantern bodies.
pub struct Body {
    pub position: Vec3,
    pub velocity: Vec3,
    pub mass: f32,
}

impl Body {
    pub fn step(&mut self, gravity: Vec3, dt: f32) {
        self.velocity += gravity * dt;
        self.position += self.velocity * dt;
        if self.position.y < 0.0 {
            self.position.y = 0.0;
            self.velocity.y *= -0.4; // lose energy on bounce
        }
    }
}
`,
  'src/styles/globals.css': `:root {
  --bg-app: #0B1120;
  --bg-panel: #0F172A;
  --accent: #F97316;
}

body {
  margin: 0;
  background: var(--bg-app);
  font-family: Inter, system-ui, sans-serif;
}
`,
  'src/main.tsx': `import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles/globals.css';

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>
);
`,
  'tools/bake_assets.py': `"""Bake textures for every .glb in assets/ before a release build."""
from pathlib import Path
import subprocess

ASSETS = Path(__file__).parent.parent / "src" / "scene"

def bake(model: Path) -> None:
    out = model.with_suffix(".baked.glb")
    subprocess.run(["gltf-transform", "optimize", str(model), str(out)], check=True)
    print(f"baked {model.name} -> {out.name}")

if __name__ == "__main__":
    for glb in sorted(ASSETS.glob("*.glb")):
        bake(glb)
`,
  '.gitignore': `node_modules
dist
.env
`,
  'package.json': `{
  "name": "kiln-app",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "dependencies": {
    "monaco-editor": "^0.58.0",
    "react": "^19.0.0",
    "three": "^0.187.0"
  }
}
`,
  'README.md': `# kiln-app

Real-time collaborative IDE for small game and 3D teams.

- Live multi-cursor editing
- Direct messages
- Shared AI assistant with per-member API key grants
- Lightweight 3D modeler
`,
};

export const langOf = (p) => ({ tsx: 'typescript', ts: 'typescript', rs: 'rust', py: 'python', css: 'css', json: 'json', md: 'markdown' }[p.split('.').pop()] || 'plaintext');

// What the scripted teammates type (file, line, column to start, text).
export const cursorScripts = [
  { who: 'alex', file: 'src/App.tsx', line: 13, col: 999, text: ' // TODO: rename per workspace' },
  { who: 'jamie', file: 'src/App.tsx', line: 11, col: 999, text: ' // persist per user' },
];

export const conversations = [
  { id: 'alex', unread: 0, messages: [
    { from: 'alex', time: '10:24 AM', text: 'Nice! The editor is looking really good. I love the collaboration highlights.' },
    { from: 'riley', time: '10:26 AM', text: 'Thanks! I just pushed a small fix for the file explorer selection. It should sync across clients now.' },
    { from: 'alex', time: '10:27 AM', text: 'Here is a quick idea for the chat panel: show the typing indicator when someone is writing.', code: `{isTyping && (\n  <div className="text-xs text-secondary">\n    {typingUser} is typing...\n  </div>\n)}` },
    { from: 'riley', time: '10:31 AM', text: 'Good call. I will add that now. Should we also show who is viewing the same file?' },
    { from: 'alex', time: '10:33 AM', text: 'Yes please. The multi-cursor experience is really smooth now.' },
  ]},
  { id: 'jamie', unread: 2, messages: [
    { from: 'jamie', time: '9:12 AM', text: 'The presence endpoint is live on staging.' },
    { from: 'jamie', time: '9:14 AM', text: 'Can you check the reconnect logic in useWebSocket when you get a chance?' },
  ]},
  { id: 'taylor', unread: 0, messages: [
    { from: 'taylor', time: 'Yesterday', text: 'Uploaded the lantern model. Orange glow on the glass, matte on the frame.' },
  ]},
  { id: 'morgan', unread: 0, messages: [] },
];

export const aiThread = [
  { kind: 'user', who: 'alex', time: '10:40 AM', text: 'Can you make the file explorer remember which folders are open?' },
  { kind: 'ai', time: '10:40 AM', via: 'alex', text: 'Sure. I stored the open folders in local storage keyed by project, and restored them on load.', edit: { file: 'src/components/FileExplorer.tsx', add: 6, del: 1 } },
  { kind: 'user', who: 'jamie', time: '10:52 AM', text: 'Explain what useCollaborators returns, in one line.' },
  { kind: 'ai', time: '10:52 AM', via: 'jamie', text: 'It returns the live list of collaborators from the presence socket and whether that socket is connected.' },
];

export const aiProviders = [
  { id: 'anthropic', name: 'Anthropic API', model: 'Claude' },
  { id: 'openai', name: 'OpenAI API', model: 'GPT' },
  { id: 'nvidia', name: 'NVIDIA API', model: 'Nemotron' },
];

export const changes = [
  { path: 'src/App.tsx', status: 'M', add: 3, del: 1 },
  { path: 'src/components/ChatPanel.tsx', status: 'M', add: 12, del: 2 },
  { path: 'src/scene/lantern.glb', status: 'A', add: 1, del: 0 },
];

export const assets = [
  { id: 'lantern', name: 'Lantern', parts: [['cylinder', '#F97316'], ['torus', '#94A3B8']] },
  { id: 'crate', name: 'Crate', parts: [['cube', '#B45309']] },
  { id: 'rock', name: 'Rock', parts: [['sphere', '#64748B']] },
  { id: 'cone-tree', name: 'Pine', parts: [['cone', '#22C55E']] },
];

export const invites = [
  { email: 'casey@studio.io', role: 'Editor', sent: '2 days ago' },
];

export const notifications = [
  { id: 'n1', type: 'ai', icon: 'sparkles', text: 'Alex gave you access to Claude (Anthropic API), up to $15 a month.', time: '5m', actions: true },
  { id: 'n2', type: 'mention', icon: 'at-sign', text: 'Jamie mentioned you in a message: “check the reconnect logic”', time: '32m' },
  { id: 'n3', type: 'commit', icon: 'git-commit-horizontal', text: 'Alex pushed 3 commits to kiln-app', time: '1h' },
  { id: 'n4', type: 'role', icon: 'shield', text: 'Morgan’s role changed to Viewer', time: '3h' },
];
