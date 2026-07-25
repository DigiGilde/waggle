import type { DefineComponent } from 'vue';

// Shared prop type for all NLDD web components.
// These are custom elements (Lit-based); Vue treats unknown attributes as
// pass-through, so we use a permissive base type and only add well-known props.
type NlddBase = DefineComponent<{
  variant?: string;
  color?: string;
  size?: string;
  disabled?: boolean | string;
  label?: string;
  name?: string;
  value?: string | number;
  min?: string | number;
  max?: string | number;
  'week-numbers'?: boolean | string;
  'first-day-of-week'?: number | string;
  placeholder?: string;
  type?: string;
  required?: boolean | string;
  readonly?: boolean | string;
  autocomplete?: string;
  text?: string;
  icon?: string;
  width?: string;
  'start-icon'?: string;
  'end-icon'?: string;
  'accessible-label'?: string;
  'label-alignment'?: string;
  'supporting-label'?: string;
  href?: string;
  target?: string;
  rel?: string;
  optional?: boolean | string;
  invalid?: boolean | string;
  valid?: boolean | string;
  checked?: boolean | string;
  background?: string;
  align?: string;
  slot?: string;
  'sticky-header'?: boolean | string;
  'sticky-footer'?: boolean | string;
  // Action / control state
  loading?: boolean | string;
  expandable?: boolean | string;
  shortcut?: string;
  'shortcut-mac'?: string;
  'shortcut-windows'?: string;
  'shortcut-linux'?: string;
  details?: string;
  // Activity indicator
  backdrop?: boolean | string;
  'show-text'?: boolean | string;
  complete?: boolean | string;
  timing?: string;
  // Popover positioning / semantics
  anchor?: string;
  placement?: string;
  centered?: boolean | string;
}>;

declare module 'vue' {
  interface GlobalComponents {
    // Buttons
    'nldd-button': NlddBase;
    'nldd-icon-button': NlddBase;
    'nldd-split-button': NlddBase;
    'nldd-button-group': NlddBase;
    'nldd-button-bar': NlddBase;
    'nldd-toolbar': NlddBase;
    'nldd-toggle-button': NlddBase;
    'nldd-toggle-button-group': NlddBase;

    // Form fields
    'nldd-form-field': NlddBase;
    'nldd-text-field': NlddBase;
    'nldd-password-field': NlddBase;
    'nldd-search-field': NlddBase;
    'nldd-number-field': NlddBase;
    'nldd-date-field': NlddBase;
    'nldd-date-picker': NlddBase;
    'nldd-dropdown': NlddBase;
    'nldd-combo-box': NlddBase;
    'nldd-stepper': NlddBase;

    // Selection
    'nldd-checkbox': NlddBase;
    'nldd-checkbox-field': NlddBase;
    'nldd-switch': NlddBase;
    'nldd-switch-field': NlddBase;
    'nldd-radio-button': NlddBase;
    'nldd-radio-button-field': NlddBase;
    'nldd-radio-button-group': NlddBase;
    'nldd-segmented-control': NlddBase;

    // Overlays / dialogs
    'nldd-modal-dialog': NlddBase;
    'nldd-inline-dialog': NlddBase;
    'nldd-popover': NlddBase;
    'nldd-tooltip': NlddBase;
    'nldd-menu': NlddBase;
    'nldd-menu-item': NlddBase;
    'nldd-menu-divider': NlddBase;
    'nldd-menu-group': NlddBase;

    // Layout
    'nldd-page': NlddBase;
    'nldd-page-sections': NlddBase;
    'nldd-simple-section': NlddBase;
    'nldd-full-bleed-section': NlddBase;
    'nldd-one-half-one-half-section': NlddBase;
    'nldd-one-third-two-thirds-section': NlddBase;
    'nldd-two-thirds-one-third-section': NlddBase;
    'nldd-container': NlddBase;
    'nldd-card': NlddBase;
    'nldd-box': NlddBase;
    'nldd-spacer': NlddBase;
    'nldd-divider': NlddBase;
    'nldd-list': NlddBase;
    'nldd-list-item': NlddBase;
    'nldd-cells': NlddBase;

    // Status / feedback
    'nldd-tag': NlddBase;
    'nldd-badge': NlddBase;
    'nldd-banner': NlddBase;
    'nldd-status-bar': NlddBase;
    'nldd-activity-indicator': NlddBase;

    // Typography / misc
    'nldd-icon': NlddBase;
    'nldd-rich-text': NlddBase;
    'nldd-title': NlddBase;
    'nldd-token': NlddBase;
    'nldd-keyboard-shortcut': NlddBase;
    'nldd-byline': NlddBase;
    'nldd-blockquote': NlddBase;
    'nldd-hero': NlddBase;
  }
}

export {};
