# AGENTS.md

This app's interface is built with Sunset (`@coditas-ai/sunset-ui`). Before writing UI code read `node_modules/@coditas-ai/sunset-ui/agents/global.md`, then `agents/rules.md`, then `agents/components/<component>.md` for each component used. The docs site is private; read the installed package.

- Never pass `className`, `style`, `asChild` or `render` to a Sunset component. Layout comes from Sunset layout components (Page, Section, Grid, Stack) or your own wrapper elements.
- Everything renders inside `SunsetProvider`. Picture icons use `weight="duotone"`.
- Dialog for confirmations and short forms; Sheet for row detail, filters and settings; never a dialog on a dialog.
- Server data goes through TanStack Query.
