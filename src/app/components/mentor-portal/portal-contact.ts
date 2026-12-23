import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import { LanguageService } from '../../services/language.service';
import { normalizeSharedEmail, normalizeSharedPhone } from '../../models/shared-mentee-profile.model';

@Component({
  selector: 'section[appPortalContact]',
  host: { class: 'professional-background-section' },
  template: `
    @let hebrew = language.language() === 'he';
    @let number = internationalPhone();
    @let address = approvedEmail();
    @if (number || address) {
      <h3 class="mentor-section-label">{{ hebrew ? 'יצירת קשר' : 'Contact' }}</h3>
      <div class="shared-contact" [class.actions-only]="actionsOnly()">
        @if (number) {
          <div class="contact-method">
            <a class="matches-retry contact-button contact-primary" [href]="'https://wa.me/' + number.slice(1)"
              target="_blank" rel="noopener noreferrer">{{ hebrew ? 'שליחת הודעה בוואטסאפ' : 'Message on WhatsApp' }}</a>
            @if (!actionsOnly()) { <bdi>{{ number }}</bdi> }
          </div>
        }
        @if (address) {
          <div class="contact-method">
            <a class="matches-retry contact-button" [class.contact-secondary]="actionsOnly()"
              [href]="mailLink(address)">{{ hebrew ? 'שליחת דוא״ל' : 'Email' }}</a>
            @if (!actionsOnly()) { <bdi>{{ address }}</bdi> }
          </div>
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .shared-contact { display: flex; flex-wrap: wrap; gap: 12px 16px; overflow-wrap: anywhere; }
    .actions-only { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
    .contact-method { display: grid; gap: 4px; min-inline-size: 0; align-content: start; }
    .actions-only .contact-method { align-content: stretch; }
    .contact-button { display: inline-flex; justify-content: center; align-items: center; min-block-size: 44px;
      margin: 0; text-align: center; text-decoration: none; }
    .contact-primary { border-color: #226347; background: #226347; color: #fff; }
    .contact-primary:hover { background: #184c35; }
    .contact-secondary { border-color: #084ba8; background: #084ba8; color: #fff; }
    .contact-secondary:hover { background: #073b84; }
    .contact-button:focus-visible { outline: 2px solid #084ba8; outline-offset: 2px; }
    @media (max-width: 480px) {
      .shared-contact { flex-direction: column; }
      .actions-only { grid-auto-flow: row; grid-auto-rows: 1fr; }
    }
  `]
})
export class PortalContactComponent {
  readonly language = inject(LanguageService);
  readonly email = input<string>();
  readonly phone = input<string>();
  readonly internationalPhone = computed(() => normalizeSharedPhone(this.phone()));
  readonly actionsOnly = input(false);
  readonly approvedEmail = computed(() => normalizeSharedEmail(this.email()));

  mailLink(email: string): string {
    return 'mailto:' + encodeURIComponent(email).replace('%40', '@');
  }
}
