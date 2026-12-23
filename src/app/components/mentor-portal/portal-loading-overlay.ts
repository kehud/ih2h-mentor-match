import { Component, effect, input, signal, ChangeDetectionStrategy } from '@angular/core';

const minimumLoadingMs = 2500;

@Component({
  selector: 'div[appPortalLoadingOverlay]',
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="matches-content" [class.is-loading]="visible()" [attr.aria-busy]="visible()"
      [attr.inert]="visible() ? '' : null">
      <ng-content />
    </div>
    <div class="auth-transition-overlay" [class.is-hidden]="!visible()" [attr.aria-hidden]="!visible()" role="status">
      <div>
        <img class="auth-transition-logo" src="assets/ih2h-logo.png" alt="">
        <span class="loading-spinner" aria-hidden="true"></span>
        <strong>{{ message() }}</strong>
      </div>
    </div>
  `
})
export class PortalLoadingOverlayComponent {
  readonly active = input.required<boolean>();
  readonly message = input.required<string>();
  protected readonly visible = signal(true);
  private visibleSince: number | null = Date.now();

  constructor() {
    effect(onCleanup => {
      if (this.active()) {
        this.visibleSince ??= Date.now();
        this.visible.set(true);
        return;
      }

      if (this.visibleSince === null) return;
      const remaining = minimumLoadingMs - (Date.now() - this.visibleSince);
      const hide = () => {
        this.visibleSince = null;
        this.visible.set(false);
      };
      if (remaining <= 0) {
        hide();
      } else {
        const timer = setTimeout(hide, remaining);
        onCleanup(() => clearTimeout(timer));
      }
    });
  }
}
