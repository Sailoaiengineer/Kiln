// Solo (personal) workspace: pure rules shared by the shell, kept free of the DOM so node --test covers them.
export const PERSONAL_NAME = 'Personal';
export const PERSONAL_MSG = 'Your personal workspace is just for you. Create a project to work with others.';
export const PERSONAL_CHAT_MSG = 'Create a project to talk with your team.';

// The name a project shows under: the personal workspace always reads "Personal".
export const projectLabel = (p) => (p?.personal ? PERSONAL_NAME : p?.name ?? 'Kiln');

// Switcher order: the personal workspace first, the rest in the order given.
export const sortProjects = (projects) => [...projects].sort((a, b) => Number(!!b.personal) - Number(!!a.personal));

// The project to open at start: the saved one while it is still listed, else the personal workspace.
export const pickStartProject = (projects, savedId) => projects.find((p) => p.id === savedId)?.id ?? projects.find((p) => p.personal)?.id ?? null;
