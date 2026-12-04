import { Routes } from '@angular/router';

import { authGuard } from './guards/auth.guard';
import { adminGuard } from './guards/admin.guard';
import { mentorGuard } from './guards/mentor.guard';
import { guestGuard } from './guards/guest.guard';

export const routes: Routes = [
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () =>
      import('./pages/login/login.component')
        .then(m => m.LoginComponent)
  },
  {
    path: '',
    canActivate: [guestGuard],
    loadComponent: () =>
      import('./pages/login/login.component')
        .then(m => m.LoginComponent)
  },
  {
    path: 'password-setup',
    loadComponent: () => import('./pages/password-setup/password-setup.component').then(m => m.PasswordSetupComponent)
  },
  {
    path: 'forgot-password',
    data: { requestPassword: true },
    loadComponent: () => import('./pages/password-setup/password-setup.component').then(m => m.PasswordSetupComponent)
  },
  {
    path: 'matches',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/matches/matches.component')
        .then(m => m.MatchesComponent)
  },
  {
    path: 'admin',
    canActivate: [adminGuard],
    loadComponent: () =>
      import('./pages/admin/admin.component')
        .then(m => m.AdminComponent)
  },
  {
    path: 'my-mentee',
    canActivate: [mentorGuard],
    loadComponent: () => import('./pages/my-mentee/my-mentee.component').then(m => m.MyMenteeComponent)
  },
  {
    path: '**',
    redirectTo: ''
  }
];
