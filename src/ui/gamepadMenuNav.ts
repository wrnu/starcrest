/**
 * Focus-ring keyboard/gamepad overlay navigator.
 * Drives Start, Pause, End, Terminal, Command Circuit, and Quick-Comms overlays
 * cleanly via D-Pad / Left Stick + Confirm (A/Cross) without polluting desktop KB/M.
 */

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), select:not(:disabled), input:not(:disabled), .term-card, .comms-row[data-comm-action]';

function isVisibleElement(el: HTMLElement): boolean {
  if (el.classList.contains('hidden')) return false;
  if (el.closest('.hidden')) return false;
  if (el.style.display === 'none' || el.style.visibility === 'hidden') return false;
  const lobbyPanel = el.closest('.lobby-panel');
  if (lobbyPanel && !lobbyPanel.classList.contains('visible')) return false;
  // In real browsers check offsetParent (fixed elements have offsetParent === null, so guard with getComputedStyle)
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  return true;
}

export class GamepadMenuNavigator {
  private activeContainer: HTMLElement | null = null;
  private focusedEl: HTMLElement | null = null;

  clearFocus(): void {
    if (this.focusedEl) {
      this.focusedEl.classList.remove('gp-focus');
      this.focusedEl = null;
    }
    this.activeContainer = null;
  }

  private resolveActiveContainer(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    const ids = [
      'start-overlay',
      'pause-overlay',
      'end-overlay',
      'hud-command-circuit',
      'hud-terminal-menu',
      'hud-comms',
    ];
    for (let i = 0; i < ids.length; i++) {
      const el = document.getElementById(ids[i]);
      if (el && el.classList.contains('visible')) {
        return el;
      }
    }
    return null;
  }

  private getFocusableItems(container: HTMLElement): HTMLElement[] {
    const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    const out: HTMLElement[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (isVisibleElement(el)) {
        out.push(el);
      }
    }
    return out;
  }

  private setFocusedElement(el: HTMLElement | null): void {
    if (this.focusedEl === el) return;
    if (this.focusedEl) {
      this.focusedEl.classList.remove('gp-focus');
    }
    this.focusedEl = el;
    if (el) {
      el.classList.add('gp-focus');
      try {
        el.scrollIntoView({ block: 'nearest' });
      } catch {
        // Ignore in headless/non-scrolling environments
      }
    }
  }

  handleInput(navX: -1 | 0 | 1, navY: -1 | 0 | 1, confirm: boolean): boolean {
    const container = this.resolveActiveContainer();
    if (!container) {
      if (this.focusedEl) this.clearFocus();
      return false;
    }

    if (container !== this.activeContainer) {
      this.setFocusedElement(null);
      this.activeContainer = container;
    }

    const items = this.getFocusableItems(container);
    if (items.length === 0) {
      this.setFocusedElement(null);
      return false;
    }

    if (this.focusedEl && !items.includes(this.focusedEl)) {
      this.setFocusedElement(null);
    }

    // Range sliders adjust smoothly with Left/Right D-Pad or Stick
    if (
      navX !== 0 &&
      this.focusedEl instanceof HTMLInputElement &&
      this.focusedEl.type === 'range'
    ) {
      const min = Number(this.focusedEl.min || '0');
      const max = Number(this.focusedEl.max || '100');
      const step = Number(this.focusedEl.step || '1') || 1;
      const cur = Number(this.focusedEl.value);
      const next = Math.max(min, Math.min(max, cur + navX * step));
      const decimals = String(step).includes('.') ? String(step).split('.')[1].length : 0;
      this.focusedEl.value = decimals > 0 ? next.toFixed(decimals) : String(Math.round(next));
      this.focusedEl.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }

    const delta = navY !== 0 ? navY : navX;
    if (delta !== 0) {
      let idx = this.focusedEl ? items.indexOf(this.focusedEl) : -1;
      if (idx < 0) {
        idx = delta > 0 ? 0 : items.length - 1;
      } else {
        idx = (idx + delta + items.length) % items.length;
      }
      this.setFocusedElement(items[idx]);
      return true;
    }

    if (confirm) {
      const target = this.focusedEl ?? items[0];
      this.setFocusedElement(target);
      if (target instanceof HTMLInputElement && target.type === 'checkbox') {
        target.checked = !target.checked;
        target.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (
        target instanceof HTMLInputElement &&
        (target.type === 'text' || target.type === 'search' || !target.type)
      ) {
        target.focus();
        target.click();
      } else if (target instanceof HTMLSelectElement && target.options.length > 0) {
        target.selectedIndex = (target.selectedIndex + 1) % target.options.length;
        target.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        target.click();
      }
      return true;
    }

    return true;
  }
}
