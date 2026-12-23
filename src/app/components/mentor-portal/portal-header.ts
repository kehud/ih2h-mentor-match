import { Component, inject, input, output, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LanguageService } from '../../services/language.service';

@Component({
  selector: 'header[appPortalHeader]',
  imports: [RouterLink],
  templateUrl: './portal-header.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './portal-header.scss'
})
export class PortalHeaderComponent {
  readonly home = input.required<string>();
  readonly loggingOut = input(false);
  readonly signOutRequested = output<void>();
  readonly languageService = inject(LanguageService);
}
