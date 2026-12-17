import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, switchMap, throwError } from 'rxjs';
import { SessionRenewalService } from './tools/server-storage/services/session-renewal.service';

/**
 * The sign-in session has expired when our API answers 401, or when a request
 * to our API fails with status 0: Cloudflare Access answers an expired
 * session with a redirect to its login page, which fetch can't follow.
 * Instead of reloading the page (which threw away unsaved work, PLRS-61), ask
 * the user to sign in again in a popup and retry the request once. If that
 * fails too, the error goes on to the caller as before.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const sessionRenewal = inject(SessionRenewalService);
  return next(req).pipe(
    catchError((error: unknown) => {
      if (
        !(error instanceof HttpErrorResponse) ||
        !isExpiredSession(error, req.url)
      ) {
        return throwError(() => error);
      }
      return sessionRenewal.renew().pipe(
        catchError(() => throwError(() => error)),
        switchMap(() => next(req)),
      );
    }),
  );
};

function isExpiredSession(error: HttpErrorResponse, url: string): boolean {
  if (error.status === 401) return true;
  if (error.status !== 0) return false;
  const target = new URL(url, window.location.origin);
  return (
    target.origin === window.location.origin &&
    target.pathname.startsWith('/api/')
  );
}
