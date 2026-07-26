// NLDD's generated Vue template types: declares every nldd-* element with the
// component's own union types, so an invalid attribute value fails typecheck
// instead of silently rendering an unstyled element.
//
// Kept in its own file: the import makes this a module, which would turn the
// ambient `declare module` statements in vite-env.d.ts into augmentations.
import '@nldd/design-system/vue';
