'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transitionScript } = require('../src/lib/page-transition.cjs');

test('only incoming content fades; reduced motion creates no animation', async () => {
  let animations = [];
  const created = [];
  const element = {
    getAnimations: () => animations,
    animate: (frames, options) => {
      const animation = { id: options.id, effect: { getKeyframes: () => frames }, pause() { this.paused = true; }, play() { this.played = true; }, cancel() { animations = animations.filter(item => item !== this); }, finished: Promise.resolve() };
      animations.push(animation);
      created.push({ frames, options, animation });
      return animation;
    },
  };
  let reduced = false;
  const run = phase => vm.runInNewContext(`(${transitionScript.toString()})('body > div', '${phase}')`, { document: { querySelectorAll: () => [element] }, setTimeout, clearTimeout, requestAnimationFrame: callback => callback(), matchMedia: () => ({ matches: reduced }) });
  await run('enter');
  assert.equal(created[0].frames[0].transform, undefined);
  assert.equal(created[0].frames[0].opacity, 0);
  assert.equal(created[0].options.duration, 150);
  assert.equal(created[0].options.easing, 'cubic-bezier(0.16, 1, 0.3, 1)');
  assert.equal(created[0].animation.paused, true);
  await run('play');
  assert.equal(created[0].animation.played, true);
  assert.equal(animations.length, 0);
  await run('enter');
  run('reset');
  assert.equal(animations.length, 0);
  reduced = true;
  await run('enter');
  assert.equal(created.length, 2);
  const css = fs.readFileSync(require.resolve('../frontend/src/style.css'), 'utf8');
  assert.ok(css.includes('opacity 150ms'));
});

test('occluded COM cold launch cannot hang forever on compositor frames or animation.finished', async () => {
  let finished = false;
  const animation = { id: 'pi-desktop-page-transition', pause() {}, play() {}, cancel() {}, finish() { finished = true; }, finished: new Promise(() => {}) };
  const element = { getAnimations: () => [animation], animate: () => ({ pause() {} }) };
  const run = phase => vm.runInNewContext(`(${transitionScript.toString()})('div', '${phase}')`, {
    document: { querySelectorAll: () => [element] }, requestAnimationFrame() {}, matchMedia: () => ({ matches: false }),
    setTimeout: callback => setTimeout(callback, 1), clearTimeout,
  });
  await run('enter');
  await run('play');
  assert.equal(finished, true);
});

test('navigation queues rapid changes without resetting the visible animation', async () => {
  const { createPageNavigation } = require('../src/lib/page-navigation.cjs');
  let page = 'manage';
  const events = [];
  let release;
  const leaving = new Promise(resolve => { release = resolve; });
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const navigation = createPageNavigation({ current: () => page, normalize: value => value, load: async () => {},
    animate: async (surface, phase) => {
      events.push(`${surface}:${phase}`);
      if (surface === 'chat' && phase === 'enter') { started(); await leaving; }
    },
    commit: next => { page = next; events.push(`commit:${next}`); },
  });
  const first = navigation.request('chat');
  await ready;
  const second = navigation.request('manage');
  assert.equal(first, second);
  assert.deepEqual(events, ['chat:enter']);
  release();
  await second;
  assert.equal(page, 'manage');
  assert.deepEqual(events, ['chat:enter', 'chat:reset']);
  events.length = 0;
  await navigation.request('manage');
  assert.deepEqual(events, [], 'Same-page clicks must not reset or replay animations');
});

test('forced runtime stop invalidates an in-flight workspace transition', async () => {
  const { createPageNavigation } = require('../src/lib/page-navigation.cjs');
  let release;
  const load = new Promise(resolve => { release = resolve; });
  const commits = [];
  const navigation = createPageNavigation({ current: () => 'manage', normalize: value => value,
    load: () => load, animate: async () => {}, commit: value => commits.push(value) });
  const pending = navigation.request('chat');
  await Promise.resolve();
  navigation.invalidate();
  release();
  await pending;
  assert.deepEqual(commits, []);
});

test('same-turn requests after a no-op are not lost', async () => {
  const { createPageNavigation } = require('../src/lib/page-navigation.cjs');
  let page = 'manage';
  const navigation = createPageNavigation({ current: () => page, normalize: value => value,
    load: async () => {}, animate: async () => {}, commit: next => { page = next; } });
  const first = navigation.request('manage');
  const last = navigation.request('chat');
  await Promise.all([first, last]);
  assert.equal(page, 'chat');
});

test('cross-surface animations exclude opaque page backgrounds and hidden Vue motion is skipped', () => {
  const main = fs.readFileSync(require.resolve('../src/main.cjs'), 'utf8');
  assert.ok(main.includes("'body > :not(script):not(style):not(link)'"));
  assert.ok(main.includes("'[data-manage-motion]'"));
  const app = fs.readFileSync(require.resolve('../frontend/src/App.vue'), 'utf8');
  assert.ok(!app.includes('v-show="desktopState?.page'));
  const css = fs.readFileSync(require.resolve('../frontend/src/style.css'), 'utf8');
  assert.ok(css.includes('[data-workspace-covered="true"] .view-fade-enter-active'));
});

test('late IPC responses cannot rewind a newer renderer state', () => {
  const source = fs.readFileSync(require.resolve('../frontend/src/desktop.ts'), 'utf8');
  const body = source.match(/export function acceptState\(state: DesktopState\) \{([\s\S]*?)\n\}/)[1];
  const desktopState = { value: null };
  const accept = vm.runInNewContext(`state => {${body}}`, { desktopState });
  accept({ revision: 2, page: 'chat' });
  accept({ revision: 1, page: 'manage' });
  assert.equal(desktopState.value.page, 'chat');
  accept({ revision: 3, page: 'manage' });
  assert.equal(desktopState.value.page, 'manage');
  accept({ revision: 4, logs: 'initial lines' });
  accept({ revision: 5, runtime: {} });
  assert.equal(desktopState.value.logs, undefined, 'Metrics must not replay stale log snapshots');
});
