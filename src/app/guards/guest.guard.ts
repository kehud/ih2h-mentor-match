import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { homeForRole } from '../models/app-user.model';
import { AuthService } from '../services/auth.service';

export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const user = await auth.getRestoredUser();

  if (!user) {
    return true;
  }

  const role = await auth.getRole(user.uid);
  if (auth.uid !== user.uid) {
    return true;
  }

  return router.parseUrl(homeForRole(role));
};
