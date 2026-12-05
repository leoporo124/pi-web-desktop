'use strict';

// Animate content, never html/body or the scrolling surface's opaque backdrop.
// Keep these keyframes in sync with frontend/src/style.css. The workspace's
// original DOM stays intact (including fixed-position elements and portals).
function transitionScript(selector, phase) {
  const elements = [...document.querySelectorAll(selector)];
  if (!elements.length) return;
  const id = 'pi-desktop-page-transition';
  const animations = () => elements.flatMap(element => element.getAnimations().filter(animation => animation.id === id));
  if (phase === 'reset') { animations().forEach(animation => animation.cancel()); return; }
  if (phase === 'play') {
    const playing = animations();
    let timer;
    const completed = Promise.all(playing.map(animation => {
      animation.play();
      return animation.finished.catch(() => {}).then(() => {
        animation.cancel();
      });
    }));
    // A COM cold launch can be occluded before Windows brings it forward.
    // Chromium then withholds compositor frames even with timers unthrottled;
    // never let a decorative animation block notification activation forever.
    return Promise.race([completed, new Promise(resolve => {
      timer = setTimeout(() => {
        playing.forEach(animation => { try { animation.finish(); } catch {} });
        resolve();
      }, 280);
    })]).finally(() => clearTimeout(timer));
  }
  animations().forEach(animation => animation.cancel());
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const element of elements) {
    const animation = element.animate([{ opacity: 0 }, { opacity: 1 }], {
      id, duration: 150,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both',
    });
    // Prepare the first frame before showing the native surface, avoiding a flash.
    animation.pause();
  }
  // Commit the prepared frame before changing native visibility. Otherwise the
  // compositor can briefly show the previous full-opacity workspace frame.
  return new Promise(resolve => {
    const timer = setTimeout(resolve, 50);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
  });
}

async function pageTransition(contents, selector, phase) {
  if (!contents || contents.isDestroyed()) return;
  // An isolated world keeps the helper out of Pi Web's application globals.
  await contents.executeJavaScriptInIsolatedWorld(1004, [{ code: `(${transitionScript.toString()})(${JSON.stringify(selector)},${JSON.stringify(phase)})` }]);
}

module.exports = { pageTransition, transitionScript };
