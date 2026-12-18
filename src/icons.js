// Only the Lucide icons Kiln uses, so the bundle stays small. Add new names here.
import { X, LayoutGrid, Code, Files, Search, GitBranch, Box, Sparkles, MessageSquare, Flame, ChevronDown, UserPlus, Phone, PanelRight, Bell, Settings, FilePlus, CopyMinus, SquareTerminal, FileCode, Braces, FileText, File, ChevronRight, FolderOpen, Folder, Split, Circle, Cylinder, Cone, Plane, Square, Torus, Plus, MousePointer2, Move, Rotate3d, Scaling, Magnet, Undo2, Redo2, BookmarkPlus, FileUp, Columns2, Maximize2, Eye, EyeOff, Lock, LockOpen, Scale, Trash2, TreePine, Lamp, Copy, CodeXml, SendHorizontal, SquarePen, User, FilePen, GitCompare, KeyRound, TriangleAlert, Settings2, ArrowRight, SearchX, CircleCheck, GitCommitHorizontal, Palette, Plug, Users, Shield, Sun, Moon, Monitor, Send, Link, Mail, UserMinus, Inbox, BellOff, Download, ChevronUp, Info, Form, Check, LogOut, Delete, Key, Server, Gamepad2, Shapes, AtSign, CloudOff, Ellipsis, FolderPlus, Pencil, Upload, Play, CircleAlert, Package, ArrowDownToLine, CopyPlus, Keyboard, Video, Database } from 'lucide';
const L = { X, LayoutGrid, Code, Files, Search, GitBranch, Box, Sparkles, MessageSquare, Flame, ChevronDown, UserPlus, Phone, PanelRight, Bell, Settings, FilePlus, CopyMinus, SquareTerminal, FileCode, Braces, FileText, File, ChevronRight, FolderOpen, Folder, Split, Circle, Cylinder, Cone, Plane, Square, Torus, Plus, MousePointer2, Move, Rotate3d, Scaling, Magnet, Undo2, Redo2, BookmarkPlus, FileUp, Columns2, Maximize2, Eye, EyeOff, Lock, LockOpen, Scale, Trash2, TreePine, Lamp, Copy, CodeXml, SendHorizontal, SquarePen, User, FilePen, GitCompare, KeyRound, TriangleAlert, Settings2, ArrowRight, SearchX, CircleCheck, GitCommitHorizontal, Palette, Plug, Users, Shield, Sun, Moon, Monitor, Send, Link, Mail, UserMinus, Inbox, BellOff, Download, ChevronUp, Info, Form, Check, LogOut, Delete, Key, Server, Gamepad2, Shapes, AtSign, CloudOff, Ellipsis, FolderPlus, Pencil, Upload, Play, CircleAlert, Package, ArrowDownToLine, CopyPlus, Keyboard, Video, Database };

// Lucide icon node -> SVG string. 16px, 1.5 stroke per the Kiln design tokens.
const toPascal = (n) => n.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase());
export function icon(name, size = 16, cls = '') {
  if (BRAND[name]) return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${BRAND[name]}</svg>`;
  const node = L[toPascal(name)];
  if (!node) { console.warn('missing icon', name); return ''; }
  const kids = node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
  return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kids}</svg>`;
}

// Brand marks (Lucide no longer ships them). Filled, single colour.
const BRAND = {
  github: '<path fill="currentColor" stroke="none" d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/>',
  figma: '<path d="M8 2h4v6.5H8a3.25 3.25 0 0 1 0-6.5Zm4 0h4a3.25 3.25 0 0 1 0 6.5h-4V2Zm0 6.5h4a3.25 3.25 0 1 1 0 6.5 3.25 3.25 0 0 1-4-3.25V8.5Zm-4 0h4V15H8a3.25 3.25 0 0 1 0-6.5Zm0 6.5h4v3.25A3.25 3.25 0 1 1 8 15Z"/>',
};
