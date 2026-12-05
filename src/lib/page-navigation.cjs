'use strict';

// One cross-surface transition at a time. Coalesce repeated requests and finish
// the current motion before changing direction, rather than resetting a visible
// fading page to full opacity on every click. The latest pending request wins.
function createPageNavigation({ current, normalize, load, animate, commit }) {
  let desired;
  let running;
  let generation = 0;
  async function drain() {
    while (desired !== undefined) {
      const target = normalize(desired);
      desired = undefined;
      const token = generation;
      if (target === 'chat') await load();
      if (token !== generation) continue;
      if (desired !== undefined && normalize(desired) !== target) continue;
      desired = undefined;
      if (target === current()) continue;
      await animate(target, 'enter');
      if (token !== generation) continue;
      if (desired !== undefined && normalize(desired) !== target) {
        await animate(target, 'reset');
        continue;
      }
      commit(target);
      await animate(target, 'play');
    }
  }
  return {
    request(next) {
      desired = next;
      if (!running) running = Promise.resolve().then(drain).finally(() => { running = null; });
      return running;
    },
    invalidate() { ++generation; desired = undefined; },
  };
}

module.exports = { createPageNavigation };
