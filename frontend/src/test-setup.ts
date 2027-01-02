import '@testing-library/jest-dom/vitest';

import type { NotificationHandle, NotificationOptions } from '@nldd/design-system/notification';
import { vi } from 'vitest';

// happy-dom eagerly fetches <iframe src>, which throws a NetworkError in the
// test env. The preview-iframe tests only assert on attributes, so switch it off.
const happyWindow = window as unknown as {
  happyDOM?: { settings: { disableIframePageLoading?: boolean } };
};
if (happyWindow.happyDOM) {
  happyWindow.happyDOM.settings.disableIframePageLoading = true;
}

// Stands in for the answered settings: with nothing stored the letter shortcuts are off.
localStorage.setItem('waggle-shortcuts-enabled', '1');

const NLDD_TAGS = [
  'nldd-button', 'nldd-button-group', 'nldd-split-button', 'nldd-icon-button', 'nldd-text-field', 'nldd-password-field',
  'nldd-number-field', 'nldd-date-field', 'nldd-date-picker', 'nldd-time-field', 'nldd-time-picker',
  'nldd-search-field', 'nldd-form-field', 'nldd-form-field-row', 'nldd-dropdown', 'nldd-file-field',
  'nldd-radio-button', 'nldd-radio-button-field', 'nldd-radio-button-group',
  'nldd-checkbox', 'nldd-checkbox-field', 'nldd-switch', 'nldd-switch-field',
  'nldd-segmented-control', 'nldd-segmented-control-item', 'nldd-inline-dialog',
  'nldd-toggle-button', 'nldd-toggle-button-group',
  'nldd-code-viewer',
  'nldd-toolbar', 'nldd-toolbar-item', 'nldd-toolbar-title', 'nldd-top-title-bar',
  'nldd-shell', 'nldd-sheet', 'nldd-page', 'nldd-page-sections', 'nldd-navigation-split-view', 'nldd-bar-split-view', 'nldd-card', 'nldd-collection', 'nldd-container', 'nldd-box',
  'nldd-list', 'nldd-list-item', 'nldd-table', 'nldd-table-row', 'nldd-cells', 'nldd-cell', 'nldd-text-cell', 'nldd-title-cell', 'nldd-icon-cell', 'nldd-spacer-cell',
  'nldd-menu', 'nldd-menu-item', 'nldd-tooltip',
  'nldd-icon', 'nldd-image', 'nldd-title', 'nldd-text', 'nldd-rich-text', 'nldd-tag', 'nldd-badge', 'nldd-spacer', 'nldd-divider',
  'nldd-keyboard-shortcut',
  'nldd-avatar',
  'nldd-banner', 'nldd-status-bar', 'nldd-notification', 'nldd-form-field-error-text',
  'nldd-activity-indicator',
  'nldd-validation-list', 'nldd-validation-item',
  'nldd-skip-link', 'nldd-tab-bar', 'nldd-tab-bar-item', 'nldd-visually-hidden',
  'nldd-sheet', 'nldd-token', 'nldd-token-field', 'nldd-top-title-bar',
];

class NlddStub extends HTMLElement {}
for (const tag of NLDD_TAGS) {
  if (!customElements.get(tag)) {
    customElements.define(tag, class extends NlddStub {});
  }
}

// nldd-modal-dialog keeps its <dialog> in its shadow root and is driven with
// show()/hide(); ConfirmDialog.vue calls both. happy-dom boots neither, so
// stub the two methods.
if (!customElements.get('nldd-modal-dialog')) {
  customElements.define('nldd-modal-dialog', class extends HTMLElement {
    show() {}
    hide() {}
  });
}

// nldd-popover exposes show()/hide()/toggle(), `open` + an anchorElement property,
// driven imperatively in onMounted. Native Popover API behavior does not boot
// in happy-dom, so stub the surface; real behavior is verified in preview.
if (!customElements.get('nldd-popover')) {
  customElements.define('nldd-popover', class extends HTMLElement {
    anchorElement: Element | null = null;
    open = false;
    show() {}
    hide() {}
    toggle() {}
  });
}

// nldd-window wraps a native <dialog> in its shadow root. happy-dom implements
// HTMLDialogElement but fires neither `cancel` nor `close` on Escape, so the
// real element cannot drive a test. The stub keeps the contract Modal.vue
// relies on: show() emits `open` (after the real component's own
// showModal()+_manageFocus() would have run - see Modal.vue's onWindowOpen),
// hide() closes and emits `close`. Escape, the backdrop click and top-layer
// stacking are verified in Playwright and in the preview.
if (!customElements.get('nldd-window')) {
  customElements.define('nldd-window', class extends HTMLElement {
    open = false;
    show() {
      this.open = true;
      this.dispatchEvent(new CustomEvent('open', { bubbles: true, composed: true }));
    }
    hide() {
      if (!this.open) return;
      this.open = false;
      this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
  });
}

// The real module registers nldd-icon and nldd-button, which are stubbed above.
// This follows its show(): an omitted field stays as it was on update(), and an
// action runs before its notification leaves.
vi.mock('@nldd/design-system/notification', () => ({
  NLDDNotification: {
    show(options: NotificationOptions): NotificationHandle {
      const element = document.createElement('nldd-notification');
      const dismiss = () => element.remove();
      const apply = ({ text, variant, duration, actions }: Partial<NotificationOptions>) => {
        if (text !== undefined) element.setAttribute('text', text);
        if (variant !== undefined) element.setAttribute('variant', variant);
        if (duration !== undefined) element.setAttribute('duration', String(duration));
        if (actions === undefined) return;
        element.replaceChildren(...actions.map((action) => {
          const button = document.createElement('nldd-button');
          button.slot = 'actions';
          button.setAttribute('text', action.text);
          button.addEventListener('click', () => {
            action.onClick?.();
            dismiss();
          });
          return button;
        }));
      };
      apply(options);
      element.addEventListener('dismiss', dismiss);
      document.body.append(element);
      return {
        element,
        dismiss,
        update: (next) => {
          apply(next);
          if (!element.isConnected) document.body.append(element);
        },
      };
    },
  },
}));
