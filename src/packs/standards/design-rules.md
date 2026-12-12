# Design rules

Follow these on every screen. A tool checks the result after you finish, so fix problems before you stop.

## Hierarchy and layout
- Each screen has one page title, one short description, and one primary action. Everything else is secondary.
- Lay out with Sunset Page, Section, Grid and Stack. Do not set gaps or margins by hand. Put custom layout on your own wrapper element, never on a Sunset component.
- A GridItem spans 12 columns by default. Set its span explicitly when you put items side by side.
- Keep related things together and put the most important information first. Do not repeat the same number or label in two places on one screen.

## Responsive and touch
- Check the screen at 390px wide. The page must not scroll sideways. Wide tables and boards scroll inside their own wrapper.
- Tap targets are at least 44px high with some space between them. Never depend on hover.

## Type and colour
- Use the Sunset type scale and colour tokens (var(--sunset-*)). Do not hard-code hex colours, font families or sizes below 12px.
- Text contrast is at least 4.5:1. Never use colour alone to show status: pair it with a word or an icon.
- No gradient text, no coloured side-stripe borders on cards, no emoji as icons. Picture icons use weight="duotone".

## States: loading, empty and error
- Every list, table, board or fetched value has a loading state, an empty state that says what to do next, and an error state with a retry. Use PageState and Empty components.
- A button that starts async work shows a loading state and cannot be pressed twice.

## Forms and copy
- Every input has a visible label and its error appears next to it. Do not rely on placeholder text as the label.
- Write sentence-case labels that say what will happen ("Save changes", not "Submit"). Error messages say what went wrong and what to do next.

## Accessibility and motion
- Icon-only buttons have an aria-label. Never remove the focus ring. Keep keyboard order the same as reading order.
- Motion must carry meaning (something appeared, moved or finished). Respect prefers-reduced-motion.
