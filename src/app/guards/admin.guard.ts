import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const adminGuard: CanActivateFn = async () => {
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

  return role === 'admin' ? true : router.createUrlTree(['/matches']);
};
