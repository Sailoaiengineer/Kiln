import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchSideViews } from './side-views.js';

const emitter = () => { const fns = []; const ev = (fn) => { fns.push(fn); return { dispose() {} }; }; ev.fire = () => fns.forEach((f) => f()); return ev; };

function fakeViews() {
  const containers = []; // { id, loc, model: { active: n, onDidChangeActiveViewDescriptors, onDidChangeContainerInfo } }
  const views = {
    onDidChangeViewContainers: emitter(), onDidChangeContainerLocation: emitter(), onDidChangeContainer: emitter(),
    getViewContainersByLocation: (loc) => containers.filter((c) => c.loc === loc),
    getViewContainerModel: (c) => c.model,
  };
  const add = (id, loc, active = 0) => {
    const c = { id, loc, model: { active, onDidChangeActiveViewDescriptors: emitter(), onDidChangeContainerInfo: emitter() } };
    containers.push(c); return c;
  };
  const list = () => containers.filter((c) => c.model.active).map((c) => ({ id: c.id, where: c.loc }));
  return { views, add, list, containers };
}

test('a container whose view turns active later (Claude Code after it starts) reaches the rail', () => {
  const f = fakeViews(), sent = [], jobs = [];
  const refresh = watchSideViews(f.views, ['side', 'aux'], f.list, (v) => sent.push(v), (fn) => jobs.push(fn));
  const run = () => { while (jobs.length) jobs.shift()(); };
  refresh(); run();
  assert.deepEqual(sent, [[]]);
  const c = f.add('claude', 'aux'); // the install registers the container before its views
  f.views.onDidChangeViewContainers.fire(); run();
  assert.equal(sent.length, 1, 'no change, nothing sent');
  c.model.active = 1; c.model.onDidChangeActiveViewDescriptors.fire(); run(); // its `when` turned true
  assert.deepEqual(sent.at(-1), [{ id: 'claude', where: 'aux' }]);
  c.model.active = 0; c.model.onDidChangeActiveViewDescriptors.fire(); run();
  assert.deepEqual(sent.at(-1), []);
});

test('a burst of events sends one update', () => {
  const f = fakeViews(), sent = [], jobs = [];
  watchSideViews(f.views, ['side'], f.list, (v) => sent.push(v), (fn) => jobs.push(fn));
  f.add('a', 'side', 1); f.add('b', 'side', 1);
  f.views.onDidChangeViewContainers.fire(); f.views.onDidChangeViewContainers.fire(); f.views.onDidChangeContainerLocation.fire();
  assert.equal(jobs.length, 1);
  jobs.shift()();
  assert.deepEqual(sent, [[{ id: 'a', where: 'side' }, { id: 'b', where: 'side' }]]);
});

test('each container model is watched once, and a moved container updates the rail', () => {
  const f = fakeViews(), sent = [], jobs = [];
  const refresh = watchSideViews(f.views, ['side', 'aux'], f.list, (v) => sent.push(v), (fn) => jobs.push(fn));
  const c = f.add('x', 'side', 1);
  let subs = 0; const orig = c.model.onDidChangeActiveViewDescriptors;
  c.model.onDidChangeActiveViewDescriptors = (fn) => { subs++; return orig(fn); };
  refresh(); jobs.shift()(); refresh(); jobs.shift()();
  assert.equal(subs, 1);
  c.loc = 'aux'; f.views.onDidChangeContainerLocation.fire(); jobs.shift()();
  assert.deepEqual(sent.at(-1), [{ id: 'x', where: 'aux' }]);
});
