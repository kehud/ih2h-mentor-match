import { NgTemplateOutlet } from '@angular/common';
import { Component, inject, input, ChangeDetectionStrategy } from '@angular/core';
import { LanguageService } from '../../services/language.service';

@Component({
  selector: 'article[appPortalProfile]',
  imports: [NgTemplateOutlet],
  host: { class: 'my-mentor-card', '[attr.aria-labelledby]': 'headingId()' },
  template: `
    <header class="my-mentor-header">
      <p>{{ label() }}</p>
      <h2 [id]="headingId()"><bdi>{{ name() }}</bdi></h2>
    </header>
    <div class="my-mentor-body" [hidden]="!showBody()">
      <ng-content />
      @let areas = connections();
      @if (areas.length) {
        <section class="mentor-connections">
          <h3 class="mentor-section-label">{{ connectionLabel() || language.t('areasOfConnection') }}</h3>
          <ng-container [ngTemplateOutlet]="tags" [ngTemplateOutletContext]="{ $implicit: areas.slice(0, 3) }" />
        </section>
      }
      @if (hasDetails() || areas.length > 3) {
        <details class="my-mentor-profile">
          <summary>
            <span class="profile-expand-label">{{ language.t('viewFullProfile') }}</span>
            <span class="profile-collapse-label">{{ language.t('showLess') }}</span>
          </summary>
          <div class="my-mentor-extra">
            @if (areas.length > 3) {
              <ng-container [ngTemplateOutlet]="tags" [ngTemplateOutletContext]="{ $implicit: areas.slice(3) }" />
            }
            <ng-content select="[portalProfileDetails]" />
          </div>
        </details>
      }
    </div>
    <ng-template #tags let-areas>
      <div class="area-pills">
        @for (area of areas; track $index) {
          <span>{{ area }}</span>
        }
      </div>
    </ng-template>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./portal-card.scss', './portal-tags.scss', './portal-profile.scss']
})
export class PortalProfileComponent {
  readonly name = input.required<string>();
  readonly label = input.required<string>();
  readonly headingId = input.required<string>();
  readonly showBody = input(true);
  readonly connections = input<readonly string[]>([]);
  readonly connectionLabel = input('');
  readonly hasDetails = input(false);
  readonly language = inject(LanguageService);
}
