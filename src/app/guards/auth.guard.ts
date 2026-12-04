import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { homeForRole } from '../models/app-user.model';
import { AuthService } from '../services/auth.service';

export const authGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const user = await auth.getRestoredUser();

  if (!user) {
    return router.createUrlTree(['/login']);
  }

  const role = await auth.getRole(user.uid);
  if (auth.uid !== user.uid) {
    return router.createUrlTree(['/login']);
  }

  return role === 'admin' || role === 'mentor' ? router.parseUrl(homeForRole(role)) : true;
};
