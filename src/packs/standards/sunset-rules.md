# Sunset UI: rules for apps that use it

## Use only Sunset
- UI is built only with the `sunset-ui` package (whatever scope it is installed under). Do not add MUI, Ant Design, Chakra, Bootstrap, Mantine or other UI kits.
- Read the package's `agents/llms.txt` or `agents/llms-full.txt` before using a component; never invent props. If the files are not installed, follow these rules and the design rules, and keep to components the repo already uses.

## Props and layout
- Never pass `className`, `style`, `asChild` or `render` to a Sunset component. Layout comes from Sunset layout components (Page, Section, Grid, Stack) or your own wrapper element.

## Dialogs and sheets
- Dialog: confirmations, short forms (6 fields or fewer), blocking decisions. Sheet: long or multi-section forms and filters. Never a dialog on a dialog or a drawer on a drawer.

## Forms and data
- Forms use React Hook Form with a zod schema and Sunset Field/Input components. Server state uses TanStack Query. Toasts use the Sonner Toaster from Sunset.

## Tests
- Every behaviour change ships with a test (Vitest + Testing Library). Run typecheck, lint and tests before declaring work done.
