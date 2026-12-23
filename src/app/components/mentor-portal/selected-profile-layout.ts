import { Component, ElementRef, input, viewChild, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'section[appSelectedProfileLayout]',
  host: { '[attr.aria-labelledby]': 'titleId()' },
  template: `
    <h1 #heading [id]="titleId()" [attr.tabindex]="focusableTitle() ? -1 : null">{{ title() }}</h1>
    <ng-content />
    @if (!hasProfile()) {
      <div class="my-mentor-card fallback-card" [attr.role]="announceFallback() ? 'status' : null">
        <ng-content select="[portalFallback]" />
      </div>
    }
    <ng-content select="[portalAfter]" />
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./portal-card.scss', './selected-profile-layout.scss']
})
export class SelectedProfileLayoutComponent {
  readonly title = input.required<string>();
  readonly titleId = input.required<string>();
  readonly hasProfile = input.required<boolean>();
  readonly focusableTitle = input(false);
  readonly announceFallback = input(false);
  private readonly heading = viewChild.required<ElementRef<HTMLHeadingElement>>('heading');

  focusTitle(): void {
    this.heading().nativeElement.focus();
  }
}
