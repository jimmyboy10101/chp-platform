# Working on chp-platform

- Plain ESM JavaScript with `// @ts-check` and JSDoc types. No build step, so the pipeline and `npx` can run it straight from GitHub.
- Node 24+. Tests use `node:test`: `npm test`. Fixtures are built in temp folders by `test/fixture.js`; don't add `.js` fixture files under `test/`.
- The standards in `standards/` are the source of truth. Code reads them; don't hard-code control text, connectors or regions in `src/`.
- A new check goes in `CHECKS` in `src/checks.js` with the control ids it gates, and needs a test that makes it fail and one that makes it pass.
- Changes must keep `../chp-template-web-app` passing (`npm run check:template`); CI checks it too.
- Dependencies are pinned to exact versions (control C10). Ask before adding one.
- Messages in check output are read by non-developers: say what's wrong and what to do, in plain words.
