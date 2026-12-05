# Third-party software

This is an independent desktop wrapper, not an official release of agegr/pi-web.

- Pi Web, https://github.com/agegr/pi-web, MIT. Downloaded into a private runtime on first use; its original license is retained there.
- Pi coding agent, https://github.com/earendil-works/pi, MIT. Installed as Pi Web's dependency; its original license is retained.
- Electron, https://www.electronjs.org, MIT, including Chromium and Node.js. The distribution includes their license files.
- proxy-chain, https://github.com/apify/proxy-chain, Apache-2.0. Provides the authenticated loopback proxy bridge for child processes; original license retained under node_modules.
- Node.js, https://nodejs.org, MIT and third-party licenses. Its official Windows distribution and license files are retained in the runtime.
- Git for Windows, https://gitforwindows.org, GPLv2 and other component licenses. Only downloaded if Git is unavailable. PortableGit's license files and source references are retained unchanged. Corresponding source is available from https://github.com/git-for-windows/git and the matching release tag.

## Pi Agent logo

`assets/pi-agent-logo.svg` is the unmodified primary logo published in the
official Pi press kit: https://pi.dev/press-kit (https://pi.dev/logo.svg).
The official repository https://github.com/earendil-works/pi also uses this mark.
Downloaded 2026-11-16. PNG and multi-resolution ICO files are raster conversions
of that SVG, without changing its shapes, colors or proportions.
The mark belongs to Earendil Inc. & contributors; using it does not imply that
this desktop wrapper is an official Pi product or is endorsed by its authors.

## Reused launcher interface

`frontend/` is adapted from the Vue / Naive UI frontend of DeepSeek Harness for
fnOS, https://github.com/yuexps/deepseek.harness.fnos.
The original application shell, overview, snapshot and log views, theme structure,
styles and store patterns are retained. Changes replace fnOS transport with
Electron IPC, remove platform-specific settings, and use Pi Web's palette.
No original Go daemon, fnOS gateway or deployment service is included.

No explicit LICENSE was found in the source repository when checked on
2026-11-17 (commit `50d7941bd7e7f033d2185fb7981e5dd433602de2`). Copyright and any
applicable rights in the reused interface remain with its original authors.
This project's MIT license applies only to independently authored desktop code
and does not purport to relicense that interface. Verify redistribution permission
with the original authors before a public release.

JavaScript dependencies retain their own licenses under node_modules.
