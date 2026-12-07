---
name: chp-accessibility
description: Build user interfaces that meet WCAG 2.2 AA in a Citizen Hosting Pipeline app. Use when creating or changing pages, forms, buttons, navigation, colours or interactive components, or when the accessibility check fails (control C13).
---

# Accessible interfaces

Everyone in the organisation must be able to use the app, including people using a keyboard, a screen reader, magnification or voice control.

## Build it this way

- **Semantic HTML first.** `<button>` for actions, `<a href>` for navigation, `<label for>` for every input, headings in order (`h1` then `h2`), `<main>`, `<nav>`, `<header>`. A `div` with a click handler is not a button.
- **Every control has a name.** Icon-only buttons need `aria-label`. Images need `alt` (empty `alt=""` if decorative).
- **Keyboard works.** Everything reachable with Tab in a sensible order, visible focus (keep the template's `:focus-visible` style), no keyboard traps, and Escape closes dialogs. Don't use positive `tabindex`.
- **Colour.** Text contrast at least 4.5:1 (3:1 for large text and UI borders). Never use colour alone to show state or errors.
- **Forms.** Errors say what went wrong and how to fix it, next to the field and announced (`aria-describedby`, `role="alert"` for the summary). Don't clear what the person typed.
- **Dynamic updates.** Results that change without a page load go in an `aria-live="polite"` region.
- **Target size.** Click targets at least 24 by 24 CSS pixels (WCAG 2.2).
- **Motion.** Respect `prefers-reduced-motion`.
- **Language.** Keep `<html lang="en">`.

## Check it

1. Run `check_repo`; fix every accessibility finding.
2. Automated checks find about a third of issues. Also use the page with the keyboard alone: Tab through everything, activate each control with Enter or Space.
3. From T2 a person from digital accessibility checks the app before go-live.
