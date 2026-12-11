# Quick Settings Manager

Reorder and manage GNOME Shell Quick Settings tiles and system-row controls.

## Features

- Drag or move Quick Settings elements with the arrow buttons.
- Set tiles to **Visible**, **Hidden** (revealed with Show more), or **Disabled**.
- Hide or show sliders and other grid elements.
- Add and reorder the user avatar, with independent visibility and size options.
- Show, hide, and reorder the controls in GNOME's system row, including any
  number of flexible spacers.
- Add a system-row Airplane Mode button and configure battery icon/percentage
  visibility.

The Airplane Mode system-row button starts hidden. Each preferences page has
its own Reset option; resetting elements preserves the User Widget settings.

## Compatibility

GNOME Shell 50 and 51.

## Development and packaging

Compile the settings schema after changing it:

```sh
glib-compile-schemas schemas/
```

Create an extension bundle with:

```sh
gnome-extensions pack \
  --extra-source=constants.js \
  --extra-source=shell \
  --extra-source=prefs \
  --extra-source=LICENSE \
  .
```

The project is licensed under the MIT License; see `LICENSE`.
