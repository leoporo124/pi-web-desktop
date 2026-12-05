'use strict';

// Await IPC/subscription in evaluate, not an async polling predicate (which some
// Playwright versions treat as an immediately truthy Promise).
module.exports = async function waitState(page, expected, timeout = 120_000) {
  return page.evaluate(({ expected, timeout }) => new Promise((resolve, reject) => {
    let off = () => {};
    const timer = setTimeout(() => { off(); reject(new Error('State wait timed out: ' + expected)); }, timeout);
    const check = state => {
      const ready = expected === 'started'
        ? state.page === 'chat' && state.runtime.status === 'running' && !state.runtime.busy
        : state.page === expected;
      if (ready) { clearTimeout(timer); off(); resolve(state); }
    };
    off = window.piDesktop.subscribe(check);
    window.piDesktop.invoke('state').then(check, reject);
  }), { expected, timeout });
};
